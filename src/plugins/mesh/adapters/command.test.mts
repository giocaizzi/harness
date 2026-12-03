import assert from "node:assert/strict";
import { test } from "node:test";

import { antigravityHooks, MAX_STOP_CONTINUES } from "../core/antigravity.mjs";
import { deriveSessionId } from "../core/ids.mjs";
import { enroll, rig, type Rig } from "../runtime/testkit.mjs";
import { eventOf, handleCommand, type CommandHost } from "./command.mjs";

function host(r: Rig, parentPid = 4242): CommandHost {
  r.procs.set(parentPid, null);
  return {
    mesh: r.mesh,
    store: r.store,
    probe: (pid) => ({ alive: r.procs.has(pid), startedAt: null }),
    run: r.run,
    parentPid,
    platform: "win32",
    cwd: "/work/app",
  };
}
const payload = (over: Record<string, unknown> = {}) => ({
  session_id: "sess-1",
  cwd: "/work/app",
  ...over,
});

void test("event names normalise across harnesses; unknown events are ignored", () => {
  assert.equal(eventOf("sessionStart"), "SessionStart");
  assert.equal(eventOf("userPromptSubmitted"), "UserPromptSubmit");
  assert.equal(eventOf("PostToolUse"), "PostToolUse");
  assert.equal(eventOf("Stop"), "Stop");
  assert.equal(eventOf(undefined), null);
  const r = rig();
  assert.equal(handleCommand(host(r), "claude", "Stop", payload()), "");
  r.cleanup();
});

void test("SessionStart registers the session under an id derived from its session id, with the harness pid", () => {
  const r = rig();
  assert.equal(handleCommand(host(r), "codex", "SessionStart", payload()), "");
  const [only] = r.mesh.live();
  assert.equal(only?.id, deriveSessionId("codex", "sess-1"));
  assert.deepEqual([only.pid, only.harness], [4242, "codex"]);
  r.cleanup();
});

void test("UserPromptSubmit and PostToolUse hand mail over as Claude and Copilot context; SessionEnd removes the session", () => {
  const r = rig("mesh");
  const h = host(r);
  handleCommand(h, "claude", "SessionStart", payload());
  const id = deriveSessionId("claude", "sess-1");
  enroll(r, { id: "omp-b", harness: "omp" });
  assert.equal(
    handleCommand(h, "claude", "UserPromptSubmit", payload()),
    "",
    "no mail, no output",
  );
  r.mesh.send("omp-b", id, "ping from omp");
  const out = JSON.parse(
    handleCommand(h, "claude", "UserPromptSubmit", payload()),
  ) as {
    hookSpecificOutput: { hookEventName: string; additionalContext: string };
  };
  assert.equal(out.hookSpecificOutput.hookEventName, "UserPromptSubmit");
  assert.match(
    out.hookSpecificOutput.additionalContext,
    /PEER INPUT \(mesh\).*ping from omp/s,
  );
  assert.equal(
    "additionalContext" in out,
    false,
    "no top-level field: Codex rejects it",
  );
  r.clock.now += 1;
  r.mesh.send("omp-b", id, "second");
  const tool = JSON.parse(
    handleCommand(h, "claude", "posttooluse", payload()),
  ) as { hookSpecificOutput: { hookEventName: string } };
  assert.equal(tool.hookSpecificOutput.hookEventName, "PostToolUse");
  handleCommand(h, "claude", "SessionEnd", payload());
  assert.equal(r.mesh.hasSession(id), false);
  r.cleanup();
});

void test("a session that missed its start is enrolled by its next event; no session id falls back to the process", () => {
  const r = rig();
  const h = host(r);
  handleCommand(h, "copilot", "userPromptSubmitted", { cwd: "/work/app" });
  assert.equal(r.mesh.live()[0]?.id, deriveSessionId("copilot", "pid:4242"));
  r.cleanup();
});

void test("held mail shows a count on a prompt and nothing at a tool boundary", () => {
  const r = rig();
  const h = host(r);
  handleCommand(h, "claude", "SessionStart", payload());
  const id = deriveSessionId("claude", "sess-1");
  r.mesh.setInbound(id, "hold");
  enroll(r, { id: "omp-b" });
  r.mesh.send("omp-b", id, "x");
  assert.equal(handleCommand(h, "claude", "PostToolUse", payload()), "");
  assert.match(
    handleCommand(h, "claude", "UserPromptSubmit", payload()),
    /1 message is held/,
  );
  r.cleanup();
});

void test("Antigravity: PreToolUse enrols and never answers (no allow that could pre-approve); Stop delivers mail as a continue", () => {
  const r = rig();
  const h = host(r);
  const first = { conversationId: "conv-9", cwd: "/work/app" };
  assert.equal(handleCommand(h, "antigravity", "PreToolUse", first), "");
  const id = deriveSessionId("antigravity", "conv-9");
  assert.equal(r.mesh.hasSession(id), true);
  assert.equal(handleCommand(h, "antigravity", "Stop", first), "");
  enroll(r, { id: "omp-b" });
  r.mesh.send("omp-b", id, "hello agy");
  assert.equal(handleCommand(h, "antigravity", "PreToolUse", first), "");
  const stop = JSON.parse(handleCommand(h, "antigravity", "Stop", first)) as {
    decision: string;
    reason: string;
  };
  assert.equal(stop.decision, "continue");
  assert.match(stop.reason, /hello agy/);
  r.cleanup();
});

void test("Antigravity: SessionStart enrols and says nothing", () => {
  const r = rig();
  const h = host(r);
  const start = { conversationId: "conv-s", cwd: "/work/app" };
  assert.equal(handleCommand(h, "antigravity", "SessionStart", start), "");
  assert.equal(
    r.mesh.hasSession(deriveSessionId("antigravity", "conv-s")),
    true,
  );
  r.cleanup();
});

void test("Antigravity: a continuation past the cap stops and leaves the mail for a later turn", () => {
  const r = rig();
  const h = host(r);
  const base = { conversationId: "conv-c", cwd: "/work/app" };
  handleCommand(h, "antigravity", "SessionStart", base);
  const id = deriveSessionId("antigravity", "conv-c");
  enroll(r, { id: "omp-b" });
  const stop = (executionNum: number): string =>
    handleCommand(h, "antigravity", "Stop", {
      ...base,
      executionNum,
      continuationActive: executionNum > 0,
    });
  r.mesh.send("omp-b", id, "one");
  assert.match(stop(MAX_STOP_CONTINUES - 1), /"continue"/);
  r.mesh.send("omp-b", id, "two");
  assert.equal(stop(MAX_STOP_CONTINUES), "");
  assert.match(stop(0), /two/, "the held mail arrives at the next turn's end");
  r.cleanup();
});

void test("the Antigravity hook group names the installed script", () => {
  const hooks = antigravityHooks("/p/mesh") as {
    SessionStart: { command: string }[];
    PreToolUse: { hooks: { command: string }[] }[];
    Stop: { command: string }[];
  };
  assert.equal(
    hooks.SessionStart[0]?.command,
    'node "/p/mesh/hooks/mesh.mjs" SessionStart --harness=antigravity',
  );
  assert.equal(
    hooks.PreToolUse[0]?.hooks[0]?.command,
    'node "/p/mesh/hooks/mesh.mjs" PreToolUse --harness=antigravity',
  );
  assert.equal(
    hooks.Stop[0]?.command,
    'node "/p/mesh/hooks/mesh.mjs" Stop --harness=antigravity',
  );
});

void test("Copilot CLI reads the top-level additionalContext", () => {
  const r = rig();
  const h = host(r);
  const first = { session_id: "cp-1", cwd: "/work/app" };
  handleCommand(h, "copilot", "SessionStart", first);
  enroll(r, { id: "omp-b" });
  r.mesh.send("omp-b", deriveSessionId("copilot", "cp-1"), "hi copilot");
  const out = JSON.parse(
    handleCommand(h, "copilot", "UserPromptSubmit", first),
  ) as Record<string, unknown>;
  assert.deepEqual(Object.keys(out), ["additionalContext"]);
  r.cleanup();
});
