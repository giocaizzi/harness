// opencode 2 plugin: the guard's rules on opencode's plugin hooks (https://opencode.ai/docs/build/plugins/server/).
// opencode reads the default export's `id` and `setup(ctx)`; scripts/install.mjs writes a stub into
// ~/.config/opencode/plugins/ that re-exports it. opencode 1 does not load it (its plugins are v1 functions).
//
// - A tool call is judged in `tool.hook("execute.before")`: a throw fails that call alone, with the reason.
// - A risky command is a real ask: the hook asserts the plugin's own `guard` permission action, and the
//   `permission.hook("evaluate")` turns it into an `ask` carrying the reason. Nobody answering within 60 s
//   (GUARD_ASK_TIMEOUT_MS; 0 waits) rejects it through `permission.reply`.
// - The stop check runs in `session.hook("experimental.idle")`, which holds the session: a failure goes back
//   as a synthetic message that runs in the same execution.
// - opencode drops a plugin whose `setup` throws, enforcement included. So only the two enforcing hooks may fail
//   setup; any other that fails to register, or an idle hook that never fires (opencode accepts an unknown hook
//   name silently), is logged to stderr and told to the agent in the next tool output of each session.
import { resolve } from "node:path";
import { createGuard } from "./bridge.mjs";
import { isRecord } from "../runtime/types.mjs";
/** The permission action the guard's asks run under: `guard (<command>)` in opencode's prompt. */
export const GUARD_ACTION = "guard";
const ROOT_TIMEOUT_MS = 2000;
const ASK_TIMEOUT_MS = 60_000;
/** opencode 2's tool call as the guard's handlers name it: its `shell`, `patch`, `skill` and `subagent` take
 *  the names and arguments the Claude-shaped payload has. */
export function guardCall(tool, input) {
    const t = isRecord(input) ? input : {};
    switch (tool.toLowerCase()) {
        case "shell":
            return { tool: "bash", input: t };
        case "patch":
            return { tool: "apply_patch", input: { input: t.patchText } };
        case "skill":
            return { tool: "skill", input: { name: t.id } };
        case "subagent":
            return {
                tool: "task",
                input: {
                    subagent_type: t.agent,
                    model: t.model,
                    prompt: t.prompt,
                    description: t.description,
                },
            };
        default:
            return { tool: tool.toLowerCase(), input: t };
    }
}
// What the agent is told when nobody answered: the user may be busy elsewhere, so the call is parked, not refused.
export const noAnswer = (seconds, call) => `No answer: nobody confirmed this command within ${String(seconds)}s, so this call (${call.slice(0, 120)}) was not run; other calls still run. This is not a refusal. Carry on with the rest of the task without it, or park it: say in your report that it is waiting for the user's approval.`;
/** The opencode guard plugin definition. */
export const guardDefinition = (deps = {}) => ({
    id: "giocaizzi.guard",
    async setup(ctx) {
        const directory = ctx.location.directory;
        const guard = createGuard({ harness: "opencode", deps });
        const env = deps.env ?? process.env;
        const now = deps.now ?? Date.now;
        const rawTimeout = Number(env.GUARD_ASK_TIMEOUT_MS);
        const askTimeoutMs = deps.askTimeoutMs ??
            (env.GUARD_ASK_TIMEOUT_MS !== undefined && !Number.isNaN(rawTimeout)
                ? rawTimeout
                : ASK_TIMEOUT_MS);
        // A session's parent and location never change: keep each answer, never a lookup still pending (a hung
        // server would pin it), so a later call asks again.
        const infos = new Map();
        const info = async (id) => {
            const known = infos.get(id);
            if (known)
                return known;
            const got = await ctx.session.get({ sessionID: id }).catch(() => null);
            if (got)
                infos.set(id, got);
            return got;
        };
        // The root of a subagent's session chain, or the id itself; a slow lookup falls back to the id.
        const roots = new Map();
        const rootOf = (id) => {
            const known = roots.get(id);
            if (known)
                return known;
            const walk = (async () => {
                let cur = id;
                for (let depth = 0; depth < 5; depth++) {
                    const parent = (await info(cur))?.parentID;
                    if (!parent)
                        break;
                    cur = parent;
                }
                return cur;
            })();
            let timer;
            const late = new Promise((done) => {
                timer = setTimeout(() => {
                    done(null);
                }, deps.rootTimeoutMs ?? ROOT_TIMEOUT_MS);
            });
            const p = Promise.race([walk, late])
                .then((root) => {
                if (root !== null)
                    return root;
                roots.delete(id);
                return id;
            })
                .finally(() => {
                clearTimeout(timer);
            });
            roots.set(id, p);
            return p;
        };
        const who = async (id) => {
            const root = await rootOf(id);
            return root !== id ? { sessionId: root, agentId: id } : { sessionId: id };
        };
        const notes = new Map(); // call id -> text appended to its result
        const asks = new Map(); // call id -> the reason of its pending guard ask
        // The risky-command ask: resolves when the user allows it, throws the reason to send the model otherwise.
        const ask = async (e, call, reason, tool, sessionId) => {
            asks.set(e.id, reason);
            const started = now();
            const ask = { timedOut: false }; // set by the timer, read after the await
            const timer = askTimeoutMs > 0
                ? setTimeout(() => {
                    void ctx.permission
                        .list({ sessionID: e.sessionID })
                        .then(async (pending) => {
                        const req = pending.find((r) => r.action === GUARD_ACTION && r.source?.id === e.id);
                        if (!req)
                            return;
                        ask.timedOut = true;
                        await ctx.permission.reply({
                            sessionID: e.sessionID,
                            requestID: req.id,
                            decision: "reject",
                            message: noAnswer(askTimeoutMs / 1000, call),
                        });
                    })
                        .catch(() => {
                        // the request is gone: it was answered meanwhile
                    });
                }, askTimeoutMs)
                : undefined;
            const result = {
                sessionId,
                cwd: directory,
                tool,
                command: call,
            };
            try {
                await ctx.permission.assert({
                    sessionID: e.sessionID,
                    ...(e.agent ? { agent: e.agent } : {}),
                    action: GUARD_ACTION,
                    resources: [call],
                    save: [],
                    source: { type: "tool", messageID: e.messageID, id: e.id },
                });
                await guard.askResult({
                    ...result,
                    result: "allow",
                    waitMs: now() - started,
                });
            }
            catch (err) {
                const waitMs = now() - started;
                if (ask.timedOut) {
                    await guard.askResult({ ...result, result: "timeout", waitMs });
                    throw new Error(`${noAnswer(askTimeoutMs / 1000, call)}\n${reason}`);
                }
                await guard.askResult({ ...result, result: "deny", waitMs });
                // A rejection with a message (feedback, a non-interactive run) is a Tool.Error the model reads and
                // continues from: add the guard's reason. A plain rejection ends the step: let it through as it is.
                if (isRecord(err) && err._tag === "Tool.Error") {
                    throw new Error(`${String(err.message)}\n${reason}`);
                }
                throw err;
            }
            finally {
                clearTimeout(timer);
                asks.delete(e.id);
            }
        };
        // What does not work in this opencode, told once per session to the agent (and logged once).
        const degraded = [];
        const told = new Set();
        const degrade = (what) => {
            if (degraded.includes(what))
                return;
            degraded.push(what);
            told.clear();
            console.error(`guard: ${what}`);
        };
        const optional = async (name, register) => {
            try {
                await register();
            }
            catch (err) {
                degrade(`the ${name} hook did not register (${err instanceof Error ? err.message : String(err)})`);
            }
        };
        // The evaluate hook first: without it, the guard's ask would fall to the user's own rules.
        await ctx.permission.hook("evaluate", (e) => {
            if (e.action !== GUARD_ACTION || e.source?.type !== "tool")
                return;
            if (e.effect === "deny")
                return;
            const reason = asks.get(e.source.id);
            // An ask the guard did not raise (a stale request after a reload): never let it through unasked.
            e.effect = reason === undefined ? "deny" : "ask";
            e.message = reason ?? "guard: this request has no pending ask";
        });
        await ctx.tool.hook("execute.before", async (e) => {
            const call = guardCall(e.tool, e.input);
            const identity = await who(e.sessionID);
            const workdir = call.input.workdir;
            const d = await guard.preTool({
                ...identity,
                cwd: call.tool === "bash" && typeof workdir === "string"
                    ? resolve(directory, workdir)
                    : directory,
                tool: call.tool,
                input: call.input,
            });
            if (d.decision === "deny")
                throw new Error(d.reason);
            if (d.decision === "ask") {
                const command = typeof call.input.command === "string" ? call.input.command : e.tool;
                await ask(e, command, d.reason ?? "", e.tool, identity.sessionId);
            }
            // opencode 2 gives a server plugin no toast: the notice goes to the agent beside the context.
            const warn = degraded.length && !told.has(e.sessionID)
                ? `Guard is degraded in this opencode: ${degraded.join("; ")}. Tell the user.`
                : undefined;
            if (warn)
                told.add(e.sessionID);
            const note = [d.context, d.notice, warn].filter(Boolean).join("\n\n");
            if (note)
                notes.set(e.id, note);
        });
        await optional("execute.after", () => ctx.tool.hook("execute.after", (e) => {
            const call = guardCall(e.tool, e.input);
            const lint = guard.postTool({
                cwd: directory,
                tool: call.tool,
                input: call.input,
            });
            const extra = [notes.get(e.id), lint].filter((x) => Boolean(x));
            notes.delete(e.id);
            if (extra.length && e.status === "completed" && e.result) {
                e.result = {
                    ...e.result,
                    content: [
                        ...(e.result.content ?? []),
                        { type: "text", text: extra.join("\n\n") },
                    ],
                };
            }
        }));
        await optional("prompt", () => ctx.session.hook("prompt", async (e) => {
            if (!e.prompt.text)
                return;
            await guard.prompt({
                ...(await who(e.sessionID)),
                cwd: directory,
                prompt: e.prompt.text,
            });
        }));
        const blocked = new Set();
        // An idle hook opencode does not know registers without an error and never fires: a finished root turn
        // with no idle call since setup tells.
        let idleRan = false;
        await optional("experimental.idle", () => ctx.session.hook("experimental.idle", async (e) => {
            idleRan = true;
            const id = e.sessionID;
            if ((await info(id))?.parentID)
                return;
            const reason = await guard.stop({
                cwd: directory,
                active: blocked.has(id),
                sessionId: id,
            });
            if (!reason) {
                blocked.delete(id);
                // warn only: queued as a note for the agent's next turn, never a re-prompt
                guard.lifecycle({ cwd: directory, sessionId: id });
                return;
            }
            blocked.add(id);
            await ctx.session
                .synthetic({ sessionID: id, text: reason })
                .catch(() => {
                // the session is gone
            });
        }));
        // Session start and end, and each model step's usage, from the event stream.
        const started = new Set();
        const models = new Map();
        const mine = async (ev, id) => {
            const dir = ev.location?.directory ?? (await info(id))?.location?.directory;
            return dir === undefined || dir === directory;
        };
        const onEvent = async (ev) => {
            const data = ev.data ?? {};
            const id = data.sessionID;
            if (!id || !(await mine(ev, id)))
                return;
            if (ev.type === "session.execution.succeeded") {
                if (!idleRan && !(await info(id))?.parentID)
                    degrade("the stop check is off: opencode's experimental.idle hook did not run at the end of a turn, so make check and a run's result gate do not run");
            }
            else if (ev.type === "session.created" ||
                ev.type === "session.execution.started") {
                if (started.has(id))
                    return;
                started.add(id);
                guard.awake();
                const parent = ev.type === "session.created"
                    ? data.parentID
                    : (await info(id))?.parentID;
                if (!parent)
                    await guard.sessionStart({
                        sessionId: id,
                        cwd: directory,
                        source: "startup",
                    });
            }
            else if (ev.type === "session.deleted") {
                started.delete(id);
                await guard.sessionEnd({ sessionId: id });
            }
            else if (ev.type === "session.step.started" &&
                data.assistantMessageID) {
                models.set(data.assistantMessageID, data.model ?? {});
            }
            else if (ev.type === "session.step.ended" &&
                data.assistantMessageID &&
                data.tokens) {
                const model = models.get(data.assistantMessageID);
                models.delete(data.assistantMessageID);
                const t = data.tokens;
                await guard.usage({
                    sessionId: (await who(id)).sessionId,
                    cwd: directory,
                    model: model?.id,
                    provider: model?.providerID,
                    tokens: {
                        input: t.input,
                        output: t.output,
                        cacheRead: t.cache?.read,
                        cacheWrite: t.cache?.write,
                        reasoning: t.reasoning,
                    },
                    costUsd: data.cost,
                });
            }
        };
        const stop = new AbortController();
        void (async () => {
            for await (const ev of ctx.event.subscribe({
                types: [
                    "session.created",
                    "session.execution.started",
                    "session.execution.succeeded",
                    "session.deleted",
                    "session.step.started",
                    "session.step.ended",
                ],
                signal: stop.signal,
            })) {
                await onEvent(ev).catch(() => {
                    // a hook never fails the session
                });
            }
        })().catch(() => {
            // the stream ended with the plugin
        });
        return () => {
            stop.abort();
        };
    },
});
