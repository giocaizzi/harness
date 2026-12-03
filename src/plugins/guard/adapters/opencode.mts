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
import { isRecord, type GuardDeps } from "../runtime/types.mjs";

/** The permission action the guard's asks run under: `guard (<command>)` in opencode's prompt. */
export const GUARD_ACTION = "guard";
const ROOT_TIMEOUT_MS = 2000;
const ASK_TIMEOUT_MS = 60_000;

interface Registration {
  dispose(): Promise<void>;
}

interface ToolSource {
  type: "tool";
  messageID: string;
  id: string;
}

export interface ToolBeforeEvent {
  tool: string;
  readonly sessionID: string;
  readonly agent?: string;
  readonly messageID: string;
  readonly id: string;
  input: unknown;
}

export interface ToolAfterEvent {
  readonly tool: string;
  readonly sessionID: string;
  readonly id: string;
  readonly input: unknown;
  readonly status: "completed" | "error";
  result?: { content?: readonly { type: string; text?: string }[] };
}

export interface PermissionEvaluation {
  readonly sessionID: string;
  readonly action: string;
  readonly resources: readonly string[];
  readonly source?: ToolSource;
  effect: "allow" | "ask" | "deny";
  message?: string;
}

export interface PermissionRequest {
  readonly id: string;
  readonly action: string;
  readonly source?: ToolSource;
}

export interface PromptEvent {
  readonly sessionID: string;
  prompt: { text: string };
}

export interface IdleEvent {
  readonly sessionID: string;
}

export interface OpencodeEvent {
  type: string;
  location?: { directory?: string };
  data?: {
    sessionID?: string;
    parentID?: string;
    assistantMessageID?: string;
    model?: { id?: string; providerID?: string };
    cost?: number;
    tokens?: {
      input?: number;
      output?: number;
      reasoning?: number;
      cache?: { read?: number; write?: number };
    };
  };
}

export interface SessionInfo {
  parentID?: string;
  location?: { directory?: string };
}

/** What opencode hands `setup`: only the parts this plugin uses. */
export interface OpencodeContext {
  location: { directory: string };
  tool: {
    hook(
      name: "execute.before",
      cb: (e: ToolBeforeEvent) => Promise<void>,
    ): Promise<Registration>;
    hook(
      name: "execute.after",
      cb: (e: ToolAfterEvent) => void,
    ): Promise<Registration>;
  };
  permission: {
    hook(
      name: "evaluate",
      cb: (e: PermissionEvaluation) => void,
    ): Promise<Registration>;
    assert(input: {
      sessionID: string;
      agent?: string;
      action: string;
      resources: string[];
      save: string[];
      source: ToolSource;
    }): Promise<void>;
    list(input: { sessionID: string }): Promise<readonly PermissionRequest[]>;
    reply(input: {
      sessionID: string;
      requestID: string;
      decision: "once" | "always" | "reject";
      message?: string;
    }): Promise<void>;
  };
  session: {
    get(input: { sessionID: string }): Promise<SessionInfo>;
    synthetic(input: { sessionID: string; text: string }): Promise<unknown>;
    hook(
      name: "prompt",
      cb: (e: PromptEvent) => Promise<void>,
    ): Promise<Registration>;
    hook(
      name: "experimental.idle",
      cb: (e: IdleEvent) => Promise<void>,
    ): Promise<Registration>;
  };
  event: {
    subscribe(options: {
      types?: string[];
      signal?: AbortSignal;
    }): AsyncIterable<OpencodeEvent>;
  };
}

export interface GuardDefinition {
  id: string;
  setup(ctx: OpencodeContext): Promise<() => void>;
}

export type OpencodeGuardDeps = GuardDeps & {
  askTimeoutMs?: number;
  now?: () => number;
};

/** opencode 2's tool call as the guard's handlers name it: its `shell`, `patch`, `skill` and `subagent` take
 *  the names and arguments the Claude-shaped payload has. */
export function guardCall(
  tool: string,
  input: unknown,
): { tool: string; input: Record<string, unknown> } {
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
export const noAnswer = (seconds: number, call: string): string =>
  `No answer: nobody confirmed this command within ${String(seconds)}s, so this call (${call.slice(0, 120)}) was not run; other calls still run. This is not a refusal. Carry on with the rest of the task without it, or park it: say in your report that it is waiting for the user's approval.`;

/** The opencode guard plugin definition. */
export const guardDefinition = (
  deps: OpencodeGuardDeps = {},
): GuardDefinition => ({
  id: "giocaizzi.guard",
  async setup(ctx) {
    const directory = ctx.location.directory;
    const guard = createGuard({ harness: "opencode", deps });
    const env = deps.env ?? process.env;
    const now = deps.now ?? Date.now;
    const rawTimeout = Number(env.GUARD_ASK_TIMEOUT_MS);
    const askTimeoutMs =
      deps.askTimeoutMs ??
      (env.GUARD_ASK_TIMEOUT_MS !== undefined && !Number.isNaN(rawTimeout)
        ? rawTimeout
        : ASK_TIMEOUT_MS);

    // A session's parent and location never change: keep each answer, never a lookup still pending (a hung
    // server would pin it), so a later call asks again.
    const infos = new Map<string, SessionInfo>();
    const info = async (id: string): Promise<SessionInfo | null> => {
      const known = infos.get(id);
      if (known) return known;
      const got = await ctx.session.get({ sessionID: id }).catch(() => null);
      if (got) infos.set(id, got);
      return got;
    };

    // The root of a subagent's session chain, or the id itself; a slow lookup falls back to the id.
    const roots = new Map<string, Promise<string>>();
    const rootOf = (id: string): Promise<string> => {
      const known = roots.get(id);
      if (known) return known;
      const walk = (async (): Promise<string> => {
        let cur = id;
        for (let depth = 0; depth < 5; depth++) {
          const parent = (await info(cur))?.parentID;
          if (!parent) break;
          cur = parent;
        }
        return cur;
      })();
      let timer: NodeJS.Timeout | undefined;
      const late = new Promise<null>((done) => {
        timer = setTimeout(() => {
          done(null);
        }, deps.rootTimeoutMs ?? ROOT_TIMEOUT_MS);
      });
      const p = Promise.race([walk, late])
        .then((root) => {
          if (root !== null) return root;
          roots.delete(id);
          return id;
        })
        .finally(() => {
          clearTimeout(timer);
        });
      roots.set(id, p);
      return p;
    };
    const who = async (
      id: string,
    ): Promise<{ agentId?: string; sessionId: string }> => {
      const root = await rootOf(id);
      return root !== id ? { sessionId: root, agentId: id } : { sessionId: id };
    };

    const notes = new Map<string, string>(); // call id -> text appended to its result
    const asks = new Map<string, string>(); // call id -> the reason of its pending guard ask

    // The risky-command ask: resolves when the user allows it, throws the reason to send the model otherwise.
    const ask = async (
      e: ToolBeforeEvent,
      call: string,
      reason: string,
      tool: string,
      sessionId: string,
    ): Promise<void> => {
      asks.set(e.id, reason);
      const started = now();
      const ask = { timedOut: false }; // set by the timer, read after the await
      const timer =
        askTimeoutMs > 0
          ? setTimeout(() => {
              void ctx.permission
                .list({ sessionID: e.sessionID })
                .then(async (pending) => {
                  const req = pending.find(
                    (r) => r.action === GUARD_ACTION && r.source?.id === e.id,
                  );
                  if (!req) return;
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
      } catch (err) {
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
      } finally {
        clearTimeout(timer);
        asks.delete(e.id);
      }
    };

    // What does not work in this opencode, told once per session to the agent (and logged once).
    const degraded: string[] = [];
    const told = new Set<string>();
    const degrade = (what: string): void => {
      if (degraded.includes(what)) return;
      degraded.push(what);
      told.clear();
      console.error(`guard: ${what}`);
    };
    const optional = async (
      name: string,
      register: () => Promise<unknown>,
    ): Promise<void> => {
      try {
        await register();
      } catch (err) {
        degrade(
          `the ${name} hook did not register (${err instanceof Error ? err.message : String(err)})`,
        );
      }
    };

    // The evaluate hook first: without it, the guard's ask would fall to the user's own rules.
    await ctx.permission.hook("evaluate", (e) => {
      if (e.action !== GUARD_ACTION || e.source?.type !== "tool") return;
      if (e.effect === "deny") return;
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
        cwd:
          call.tool === "bash" && typeof workdir === "string"
            ? resolve(directory, workdir)
            : directory,
        tool: call.tool,
        input: call.input,
      });
      if (d.decision === "deny") throw new Error(d.reason);
      if (d.decision === "ask") {
        const command =
          typeof call.input.command === "string" ? call.input.command : e.tool;
        await ask(e, command, d.reason ?? "", e.tool, identity.sessionId);
      }
      // opencode 2 gives a server plugin no toast: the notice goes to the agent beside the context.
      const warn =
        degraded.length && !told.has(e.sessionID)
          ? `Guard is degraded in this opencode: ${degraded.join("; ")}. Tell the user.`
          : undefined;
      if (warn) told.add(e.sessionID);
      const note = [d.context, d.notice, warn].filter(Boolean).join("\n\n");
      if (note) notes.set(e.id, note);
    });

    await optional("execute.after", () =>
      ctx.tool.hook("execute.after", (e) => {
        const call = guardCall(e.tool, e.input);
        const lint = guard.postTool({
          cwd: directory,
          tool: call.tool,
          input: call.input,
        });
        const extra = [notes.get(e.id), lint].filter((x): x is string =>
          Boolean(x),
        );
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
      }),
    );

    await optional("prompt", () =>
      ctx.session.hook("prompt", async (e) => {
        if (!e.prompt.text) return;
        await guard.prompt({
          ...(await who(e.sessionID)),
          cwd: directory,
          prompt: e.prompt.text,
        });
      }),
    );

    const blocked = new Set<string>();
    // An idle hook opencode does not know registers without an error and never fires: a finished root turn
    // with no idle call since setup tells.
    let idleRan = false;
    await optional("experimental.idle", () =>
      ctx.session.hook("experimental.idle", async (e) => {
        idleRan = true;
        const id = e.sessionID;
        if ((await info(id))?.parentID) return;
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
      }),
    );

    // Session start and end, and each model step's usage, from the event stream.
    const started = new Set<string>();
    const models = new Map<string, { id?: string; providerID?: string }>();
    const mine = async (ev: OpencodeEvent, id: string): Promise<boolean> => {
      const dir =
        ev.location?.directory ?? (await info(id))?.location?.directory;
      return dir === undefined || dir === directory;
    };
    const onEvent = async (ev: OpencodeEvent): Promise<void> => {
      const data = ev.data ?? {};
      const id = data.sessionID;
      if (!id || !(await mine(ev, id))) return;
      if (ev.type === "session.execution.succeeded") {
        if (!idleRan && !(await info(id))?.parentID)
          degrade(
            "the stop check is off: opencode's experimental.idle hook did not run at the end of a turn, so make check and a run's result gate do not run",
          );
      } else if (
        ev.type === "session.created" ||
        ev.type === "session.execution.started"
      ) {
        if (started.has(id)) return;
        started.add(id);
        guard.awake();
        const parent =
          ev.type === "session.created"
            ? data.parentID
            : (await info(id))?.parentID;
        if (!parent)
          await guard.sessionStart({
            sessionId: id,
            cwd: directory,
            source: "startup",
          });
      } else if (ev.type === "session.deleted") {
        started.delete(id);
        await guard.sessionEnd({ sessionId: id });
      } else if (
        ev.type === "session.step.started" &&
        data.assistantMessageID
      ) {
        models.set(data.assistantMessageID, data.model ?? {});
      } else if (
        ev.type === "session.step.ended" &&
        data.assistantMessageID &&
        data.tokens
      ) {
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
