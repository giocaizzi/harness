// Tests only: an opencode 2 plugin context that runs the guard definition the way opencode does, with the user's
// answer to a permission prompt scripted. Every hook is called with opencode's own event shapes.
import { guardDefinition, } from "./opencode.mjs";
class ToolError extends Error {
    _tag = "Tool.Error";
}
export async function fakeOpencode(directory, deps = {}, answer = "once", 
/** Hook names whose registration fails, as in an opencode without them. */
missing = []) {
    const hooks = new Map();
    const on = (name, cb) => {
        if (missing.includes(name))
            return Promise.reject(new Error(`unknown hook ${name}`));
        hooks.set(name, [...(hooks.get(name) ?? []), cb]);
        return Promise.resolve({ dispose: () => Promise.resolve() });
    };
    const run = async (name, e) => {
        for (const cb of hooks.get(name) ?? [])
            await cb(e);
    };
    const pending = new Map();
    let seq = 0;
    // The event stream: `emit` resolves when the plugin asks for the next event, i.e. it finished the last one.
    const queue = [];
    let wake;
    let handled;
    let closed = false;
    const stream = (signal) => ({
        [Symbol.asyncIterator]: () => ({
            next: async () => {
                handled?.();
                handled = undefined;
                while (!queue.length && !closed && !signal?.aborted)
                    await new Promise((r) => (wake = r));
                const value = queue.shift();
                return value
                    ? { value, done: false }
                    : { value: undefined, done: true };
            },
        }),
    });
    const fake = {
        asked: [],
        replies: [],
        synthetic: [],
        get: (sessionID) => Promise.resolve(fake.sessions.get(sessionID) ?? {}),
        sessions: new Map(),
        answer,
        before: async ({ tool = "shell", input, id = "c1", sessionID = "s" }) => {
            const e = {
                tool,
                sessionID,
                agent: "build",
                messageID: "m1",
                id,
                input,
            };
            await run("execute.before", e);
        },
        after: async ({ tool = "shell", input, id = "c1", sessionID = "s" }) => {
            const e = {
                tool,
                sessionID,
                id,
                input,
                status: "completed",
                result: { content: [{ type: "text", text: "done" }] },
            };
            await run("execute.after", e);
            return (e.result?.content ?? [])
                .slice(1)
                .map((c) => c.text ?? "")
                .join("\n");
        },
        prompt: (text, sessionID = "s") => {
            const e = { sessionID, prompt: { text } };
            return run("prompt", e);
        },
        idle: (sessionID = "s") => {
            const e = { sessionID };
            return run("experimental.idle", e);
        },
        emit: (ev) => {
            const done = new Promise((r) => (handled = r));
            queue.push(ev);
            wake?.();
            return done;
        },
        dispose: () => {
            closed = true;
            wake?.();
        },
    };
    const ctx = {
        location: { directory },
        tool: { hook: on },
        session: {
            get: ({ sessionID }) => fake.get(sessionID),
            synthetic: (m) => {
                fake.synthetic.push(m);
                return Promise.resolve({});
            },
            hook: on,
        },
        permission: {
            hook: on,
            assert: async (input) => {
                const e = {
                    sessionID: input.sessionID,
                    action: input.action,
                    resources: input.resources,
                    source: input.source,
                    effect: "allow",
                };
                await run("evaluate", e);
                if (e.effect === "allow")
                    return;
                if (e.effect === "deny")
                    throw new ToolError(e.message ?? "denied");
                const id = `per_${String(++seq)}`;
                fake.asked.push({
                    id,
                    action: input.action,
                    source: input.source,
                    sessionID: input.sessionID,
                    message: e.message,
                });
                if (fake.answer === "once")
                    return;
                if (fake.answer === "reject")
                    throw new ToolError("The user rejected this request.");
                await new Promise((resolve, reject) => {
                    pending.set(id, { resolve, reject, sessionID: input.sessionID });
                });
            },
            list: ({ sessionID }) => Promise.resolve(fake.asked.filter((r) => pending.has(r.id) && r.sessionID === sessionID)),
            reply: (r) => {
                fake.replies.push(r);
                const p = pending.get(r.requestID);
                pending.delete(r.requestID);
                if (r.decision === "reject")
                    p?.reject(new ToolError(r.message ?? "rejected"));
                else
                    p?.resolve();
                return Promise.resolve();
            },
        },
        event: { subscribe: ({ signal }) => stream(signal) },
    };
    const cleanup = await guardDefinition(deps).setup(ctx);
    const dispose = fake.dispose.bind(fake);
    fake.dispose = () => {
        dispose();
        cleanup();
    };
    return fake;
}
