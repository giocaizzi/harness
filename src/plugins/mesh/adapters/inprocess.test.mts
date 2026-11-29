import assert from "node:assert/strict";
import { test } from "node:test";

import { enroll, rig, type Rig } from "../runtime/testkit.mjs";
import type { MeshHost } from "../runtime/create.mjs";
import { InProcessSession } from "./inprocess.mjs";
import meshOmp, {
  type OmpApi,
  type OmpBeforeAgentStartEvent,
  type OmpContext,
} from "./omp.mjs";
import {
  meshDefinition,
  type ContextEvent,
  type PromptEvent,
} from "./opencode.mjs";
import meshPi, { type PiApi } from "./pi.mjs";

function deps(r: Rig, pid = 7001) {
  r.procs.set(pid, null);
  const exits: (() => void)[] = [];
  const host: MeshHost = {
    mesh: r.mesh,
    store: r.store,
    run: r.run,
    probe: (p) => ({ alive: r.procs.has(p), startedAt: null }),
  };
  return {
    load: () => host,
    pid,
    env: {},
    onExit: (cb: () => void) => exits.push(cb),
    exits,
  };
}

void test("a session joins once per process, refreshes on a second start, and leaves on end and on process exit", () => {
  const r = rig();
  const d = deps(r);
  const s = new InProcessSession("pi", d);
  assert.equal(s.receive("prompt"), "", "before start: nothing, no throw");
  s.start("/work/app");
  s.start("/work/app");
  assert.equal(r.mesh.live().length, 1);
  assert.equal(d.exits.length, 1, "one exit hook, not one per start");
  d.exits[0]?.();
  assert.deepEqual(r.mesh.live(), []);
  assert.equal(s.id, null);
  r.cleanup();
});

void test("HARNESS_MESH=off and an unavailable mesh leave the session untouched", () => {
  const r = rig();
  const off = new InProcessSession("pi", {
    ...deps(r),
    env: { HARNESS_MESH: "off" },
  });
  off.start("/work/app");
  assert.deepEqual(r.mesh.live(), []);
  const broken = new InProcessSession("pi", {
    load: () => null,
    pid: 1,
    env: {},
    onExit: () => undefined,
  });
  broken.start("/x");
  assert.equal(broken.receive("tool"), "");
  const throwing = new InProcessSession("pi", {
    load: () => {
      throw new Error("boom");
    },
    pid: 1,
    env: {},
    onExit: () => undefined,
  });
  assert.doesNotThrow(() => {
    throwing.start("/x");
    throwing.end();
  });
  r.cleanup();
});

void test("pi: registers on session_start, transforms the prompt and appends tool output, leaves on shutdown; a subagent child stays out", () => {
  const r = rig();
  const d = deps(r);
  const handlers = new Map<string, (...args: never[]) => unknown>();
  const api = {
    on: (event: string, handler: (...args: never[]) => unknown) =>
      handlers.set(event, handler),
  } as unknown as PiApi;
  meshPi(api, d);
  const call = (event: string, ...args: unknown[]): unknown =>
    (handlers.get(event) as (...a: unknown[]) => unknown)(...args);
  call("session_start", {}, { cwd: "/work/app" });
  const self = r.mesh.live()[0]?.id ?? "";
  enroll(r, { id: "omp-b", harness: "omp" });
  assert.deepEqual(call("input", { text: "do it" }), { action: "continue" });
  assert.equal(call("tool_result", { content: [] }), undefined);
  r.mesh.send("omp-b", self, "pi mail");
  const input = call("input", { text: "do it" }) as {
    action: string;
    text: string;
  };
  assert.equal(input.action, "transform");
  assert.match(input.text, /PEER INPUT.*pi mail.*\n\ndo it$/s);
  r.clock.now += 1;
  r.mesh.send("omp-b", self, "tool mail");
  const result = call("tool_result", {
    content: [{ type: "text", text: "out" }],
  }) as { content: { text: string }[] };
  assert.equal(result.content[0]?.text, "out");
  assert.match(result.content[1]?.text ?? "", /tool mail/);
  call("session_shutdown");
  assert.equal(r.mesh.hasSession(self), false);
  const child = new Map<string, unknown>();
  meshPi(
    {
      on: (event: string, handler: unknown) => child.set(event, handler),
    },
    { ...d, env: { GUARD_PARENT_SESSION: "p" } },
  );
  assert.equal(child.size, 0);
  r.cleanup();
});

void test("omp: mail rides before_agent_start (once per prompt, repeated on a retry) and tool_result; children never join", () => {
  const r = rig();
  const d = deps(r);
  let now = 1000;
  const handlers = new Map<string, (...args: never[]) => unknown>();
  const api = {
    on: (event: string, handler: (...args: never[]) => unknown) =>
      handlers.set(event, handler),
  } as unknown as OmpApi;
  meshOmp(api, { ...d, now: () => now });
  const call = (event: string, ...args: unknown[]): unknown =>
    (handlers.get(event) as (...a: unknown[]) => unknown)(...args);
  const main: OmpContext = { cwd: "/work/app", agent: { kind: "main" } };
  const sub: OmpContext = { cwd: "/work/app", agent: { kind: "sub", id: "s" } };
  call("session_start", {}, sub);
  assert.deepEqual(r.mesh.live(), [], "a child does not join");
  call("session_start", {}, main);
  const self = r.mesh.live()[0]?.id ?? "";
  enroll(r, { id: "claude-b" });
  assert.equal(
    call("before_agent_start", {
      prompt: "go",
    } satisfies OmpBeforeAgentStartEvent),
    undefined,
  );
  r.mesh.send("claude-b", self, "omp mail");
  const first = call("before_agent_start", { prompt: "go" }) as {
    message: {
      customType: string;
      content: string;
      display: boolean;
      attribution: string;
    };
  };
  assert.equal(first.message.customType, "mesh-peer-input");
  assert.equal(first.message.attribution, "agent");
  assert.match(first.message.content, /omp mail/);
  now += 1000;
  assert.deepEqual(
    call("before_agent_start", { prompt: "go" }),
    first,
    "a host retry of the same prompt gets the same message",
  );
  now += 10_000;
  assert.equal(
    call("before_agent_start", { prompt: "go" }),
    undefined,
    "and a later prompt gets none",
  );
  assert.equal(
    call("before_agent_start", { prompt: "", reason: "revive" }),
    undefined,
  );
  r.clock.now += 1;
  r.mesh.send("claude-b", self, "tool mail");
  assert.equal(call("tool_result", {}, sub), undefined);
  assert.match(
    (call("tool_result", {}, main) as { additionalContext: string })
      .additionalContext,
    /tool mail/,
  );
  call("session_shutdown", {}, sub);
  assert.equal(
    r.mesh.hasSession(self),
    true,
    "a child's shutdown leaves the parent",
  );
  call("session_shutdown", {}, main);
  assert.equal(r.mesh.hasSession(self), false);
  r.cleanup();
});

void test("opencode: registers at load; mail goes ahead of the prompt and into the next model request", async () => {
  const r = rig();
  const d = deps(r);
  let onPrompt: (event: PromptEvent) => void = () => undefined;
  let onContext: (event: ContextEvent) => void = () => undefined;
  await meshDefinition(d).setup({
    location: { directory: "/work/app" },
    session: {
      hook: (name: "prompt" | "context", callback: never): Promise<void> => {
        if (name === "prompt") onPrompt = callback;
        else onContext = callback;
        return Promise.resolve();
      },
    },
  });
  const self = r.mesh.live()[0]?.id ?? "";
  assert.ok(self.startsWith("opencode-"));
  enroll(r, { id: "omp-b", harness: "omp" });
  const quiet: PromptEvent = { prompt: { text: "hello" } };
  onPrompt(quiet);
  assert.equal(quiet.prompt.text, "hello");
  r.mesh.send("omp-b", self, "oc mail");
  const prompt: PromptEvent = { prompt: { text: "hello" } };
  onPrompt(prompt);
  assert.match(prompt.prompt.text, /^PEER INPUT.*oc mail.*\n\nhello$/s);
  r.clock.now += 1;
  r.mesh.send("omp-b", self, "later");
  const context: ContextEvent = { messages: [] };
  onContext(context);
  assert.equal(context.messages.length, 1);
  assert.match(
    context.messages[0]?.content[0]?.text ?? "",
    /PEER INPUT.*later/s,
  );
  d.exits[0]?.();
  assert.equal(r.mesh.hasSession(self), false);
  r.cleanup();
});
