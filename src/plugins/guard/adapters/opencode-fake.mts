// Tests only: an opencode 2 plugin context that runs the guard definition the way opencode does, with the user's
// answer to a permission prompt scripted. Every hook is called with opencode's own event shapes.
import {
  guardDefinition,
  type IdleEvent,
  type OpencodeContext,
  type OpencodeEvent,
  type OpencodeGuardDeps,
  type PermissionEvaluation,
  type PermissionRequest,
  type PromptEvent,
  type SessionInfo,
  type ToolAfterEvent,
  type ToolBeforeEvent,
} from "./opencode.mjs";

/** How the user answers a permission prompt: allow once, reject (with a message), or not at all. */
export type FakeAnswer = "once" | "reject" | "pending";

type Hook = (e: never) => Promise<void> | void;

export interface FakeOpencode {
  /** The permission requests opencode published, as the user saw them. */
  asked: (PermissionRequest & { message?: string; sessionID: string })[];
  replies: { requestID: string; decision: string; message?: string }[];
  synthetic: { sessionID: string; text: string }[];
  sessions: Map<string, SessionInfo>;
  /** `session.get`: the `sessions` entry by default; a test may hang or fail it. */
  get: (sessionID: string) => Promise<SessionInfo>;
  answer: FakeAnswer;
  /** A tool call: resolves when opencode would run it, rejects with the error the model would read. */
  before(call: {
    tool?: string;
    input: unknown;
    id?: string;
    sessionID?: string;
  }): Promise<void>;
  /** The text appended to a completed call's result, or "". */
  after(call: {
    tool?: string;
    input: unknown;
    id?: string;
    sessionID?: string;
  }): Promise<string>;
  prompt(text: string, sessionID?: string): Promise<void>;
  idle(sessionID?: string): Promise<void>;
  /** One event on the stream; resolves once the plugin has handled it. */
  emit(ev: OpencodeEvent): Promise<void>;
  dispose(): void;
}

class ToolError extends Error {
  readonly _tag = "Tool.Error";
}

export async function fakeOpencode(
  directory: string,
  deps: OpencodeGuardDeps = {},
  answer: FakeAnswer = "once",
  /** Hook names whose registration fails, as in an opencode without them. */
  missing: readonly string[] = [],
): Promise<FakeOpencode> {
  const hooks = new Map<string, Hook[]>();
  const on = (name: string, cb: Hook) => {
    if (missing.includes(name))
      return Promise.reject(new Error(`unknown hook ${name}`));
    hooks.set(name, [...(hooks.get(name) ?? []), cb]);
    return Promise.resolve({ dispose: () => Promise.resolve() });
  };
  const run = async (name: string, e: unknown): Promise<void> => {
    for (const cb of hooks.get(name) ?? []) await cb(e as never);
  };
  const pending = new Map<
    string,
    { resolve: () => void; reject: (err: Error) => void; sessionID: string }
  >();
  let seq = 0;

  // The event stream: `emit` resolves when the plugin asks for the next event, i.e. it finished the last one.
  const queue: OpencodeEvent[] = [];
  let wake: (() => void) | undefined;
  let handled: (() => void) | undefined;
  let closed = false;
  const stream = (signal?: AbortSignal): AsyncIterable<OpencodeEvent> => ({
    [Symbol.asyncIterator]: () => ({
      next: async () => {
        handled?.();
        handled = undefined;
        while (!queue.length && !closed && !signal?.aborted)
          await new Promise<void>((r) => (wake = r));
        const value = queue.shift();
        return value
          ? { value, done: false }
          : { value: undefined, done: true };
      },
    }),
  });

  const fake: FakeOpencode = {
    asked: [],
    replies: [],
    synthetic: [],
    get: (sessionID) => Promise.resolve(fake.sessions.get(sessionID) ?? {}),
    sessions: new Map(),
    answer,
    before: async ({ tool = "shell", input, id = "c1", sessionID = "s" }) => {
      const e: ToolBeforeEvent = {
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
      const e: ToolAfterEvent = {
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
      const e: PromptEvent = { sessionID, prompt: { text } };
      return run("prompt", e);
    },
    idle: (sessionID = "s") => {
      const e: IdleEvent = { sessionID };
      return run("experimental.idle", e);
    },
    emit: (ev) => {
      const done = new Promise<void>((r) => (handled = r));
      queue.push(ev);
      wake?.();
      return done;
    },
    dispose: () => {
      closed = true;
      wake?.();
    },
  };

  const ctx: OpencodeContext = {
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
        const e: PermissionEvaluation = {
          sessionID: input.sessionID,
          action: input.action,
          resources: input.resources,
          source: input.source,
          effect: "allow",
        };
        await run("evaluate", e);
        if (e.effect === "allow") return;
        if (e.effect === "deny") throw new ToolError(e.message ?? "denied");
        const id = `per_${String(++seq)}`;
        fake.asked.push({
          id,
          action: input.action,
          source: input.source,
          sessionID: input.sessionID,
          message: e.message,
        });
        if (fake.answer === "once") return;
        if (fake.answer === "reject")
          throw new ToolError("The user rejected this request.");
        await new Promise<void>((resolve, reject) => {
          pending.set(id, { resolve, reject, sessionID: input.sessionID });
        });
      },
      list: ({ sessionID }) =>
        Promise.resolve(
          fake.asked.filter(
            (r) => pending.has(r.id) && r.sessionID === sessionID,
          ),
        ),
      reply: (r) => {
        fake.replies.push(r);
        const p = pending.get(r.requestID);
        pending.delete(r.requestID);
        if (r.decision === "reject")
          p?.reject(new ToolError(r.message ?? "rejected"));
        else p?.resolve();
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
