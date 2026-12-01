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

/** A watcher the test fires by hand, and a host API that records what the extension sends. */
function wakeRig(r: Rig) {
  const fires: (() => void)[] = [];
  const d = {
    ...deps(r),
    waker: {
      watch: (_dir: string, _keep: boolean, onChange: () => void) => {
        fires.push(onChange);
        return { close: () => undefined, on: () => undefined };
      },
      pollMs: 60_000,
      debounceMs: 1,
      now: () => r.clock.now,
    },
  };
  const handlers = new Map<string, (...args: never[]) => unknown>();
  const sent: [Record<string, unknown>, Record<string, unknown>][] = [];
  const api = {
    on: (event: string, handler: (...args: never[]) => unknown) =>
      handlers.set(event, handler),
    sendMessage: (
      message: Record<string, unknown>,
      options: Record<string, unknown>,
    ) => sent.push([message, options]),
  };
  const call = (event: string, ...args: unknown[]): unknown =>
    (handlers.get(event) as (...a: unknown[]) => unknown)(...args);
  const fire = async (): Promise<void> => {
    for (const f of fires) f();
    await new Promise((resolve) => setTimeout(resolve, 15));
  };
  return { d, api, call, sent, fire };
}

void test("omp wake: direct mail to an idle session is a follow-up custom message that starts a turn; busy, a broadcast or WAKE=off do not", async () => {
  const r = rig();
  const w = wakeRig(r);
  let idle = false;
  meshOmp(w.api as unknown as OmpApi, w.d);
  const main = {
    cwd: "/work/app",
    agent: { kind: "main" },
    isIdle: () => idle,
  };
  w.call("session_start", {}, main);
  const self = r.mesh.live()[0]?.id ?? "";
  enroll(r, { id: "claude-b" });
  r.mesh.broadcast("claude-b", "for everyone");
  await w.fire();
  assert.equal(w.sent.length, 0, "a broadcast alone does not wake");
  r.mesh.send("claude-b", self, "are you there?");
  await w.fire();
  assert.equal(w.sent.length, 0, "a busy session is not woken");
  idle = true;
  await w.fire();
  assert.equal(w.sent.length, 1);
  const [message, options] = w.sent[0] ?? [{}, {}];
  assert.deepEqual(options, { triggerTurn: true, deliverAs: "followUp" });
  assert.equal(message.customType, "mesh-peer-input");
  assert.equal(message.attribution, "agent");
  assert.equal(message.display, true);
  assert.match(String(message.content), /not from the user/);
  assert.match(String(message.content), /are you there\?/);
  assert.match(
    String(message.content),
    /for everyone/,
    "the broadcast rides along",
  );
  w.call("session_shutdown", {}, main);
  r.cleanup();

  const off = rig();
  const quiet = wakeRig(off);
  meshOmp(quiet.api as unknown as OmpApi, {
    ...quiet.d,
    env: { HARNESS_MESH_WAKE: "off" },
  });
  quiet.call(
    "session_start",
    {},
    { cwd: "/work/app", agent: { kind: "main" } },
  );
  const id = off.mesh.live()[0]?.id ?? "";
  enroll(off, { id: "claude-b" });
  off.mesh.send("claude-b", id, "hello");
  await quiet.fire();
  assert.equal(quiet.sent.length, 0, "HARNESS_MESH_WAKE=off never wakes");
  assert.equal(
    off.store.pending(id).length,
    1,
    "the mail waits for the next turn",
  );
  off.cleanup();
});

void test("pi wake: a custom message with triggerTurn and followUp, never a user message; a subagent child never arms", async () => {
  const r = rig();
  const w = wakeRig(r);
  meshPi(w.api as unknown as PiApi, w.d);
  w.call("session_start", {}, { cwd: "/work/app", isIdle: () => true });
  const self = r.mesh.live()[0]?.id ?? "";
  enroll(r, { id: "claude-b" });
  r.mesh.send("claude-b", self, "pi, wake up");
  await w.fire();
  assert.equal(w.sent.length, 1);
  const [message, options] = w.sent[0] ?? [{}, {}];
  assert.deepEqual(options, { triggerTurn: true, deliverAs: "followUp" });
  assert.equal(message.customType, "mesh-peer-input");
  assert.match(String(message.content), /pi, wake up/);
  r.clock.now += 1000;
  r.mesh.send("claude-b", self, "inside the gap");
  await w.fire();
  assert.equal(w.sent.length, 1, "the gap holds the next wake");
  w.call("session_shutdown");
  r.cleanup();

  const c = rig();
  const child = wakeRig(c);
  meshPi(child.api as unknown as PiApi, {
    ...child.d,
    env: { GUARD_PARENT_SESSION: "p" },
  });
  assert.equal(child.sent.length, 0);
  c.cleanup();
});
