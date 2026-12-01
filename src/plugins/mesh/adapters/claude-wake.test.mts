import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";

import { deriveSessionId } from "../core/ids.mjs";
import { isRecord } from "../core/schema.mjs";
import { rig, type Rig } from "../runtime/testkit.mjs";
import {
  runWakeHook,
  WAKE_HOOK_TIMEOUT_S,
  wakeHarness,
  type WakeHookDeps,
} from "./claude-wake.mjs";
import { harnessOf, type CommandHost } from "./command.mjs";

const SELF = 9100;

function host(r: Rig): CommandHost {
  // The harness pid is this test process: the watcher checks it with `kill -0`, the fake probe by the map.
  r.procs.set(process.pid, null);
  r.procs.set(SELF, null);
  return {
    mesh: r.mesh,
    store: r.store,
    probe: (pid) => ({ alive: r.procs.has(pid), startedAt: null }),
    run: r.run,
    parentPid: process.pid,
    platform: "win32",
    cwd: "/work/app",
  };
}

const payload = { session_id: "sess-1", cwd: "/work/app" };
const ID = deriveSessionId("claude", "sess-1");

function deps(over: Partial<WakeHookDeps> = {}): WakeHookDeps {
  return {
    env: {},
    selfPid: SELF,
    watchMs: 2000,
    waker: { pollMs: 10, debounceMs: 1 },
    ...over,
  };
}

/** A registered peer that can send to the watched session. */
function peer(r: Rig): string {
  r.procs.set(process.pid, null);
  r.mesh.register({
    id: "codex-peer",
    harness: "codex",
    pid: process.pid,
    pidStartedAt: null,
    cwd: "/work/app",
    repo: "/work/app",
    worktree: "/work/app",
    branch: "main",
  });
  return "codex-peer";
}

void test("harnessOf: the flag wins; Copilot CLI is told from Claude Code although it sets both", () => {
  assert.equal(
    harnessOf(["--harness=codex"], { CLAUDE_PLUGIN_DATA: "/d" }),
    "codex",
  );
  assert.equal(
    harnessOf(["--harness=bogus"], { CLAUDE_PLUGIN_DATA: "/d" }),
    "claude",
  );
  assert.equal(
    harnessOf([], { CLAUDE_PLUGIN_DATA: "/d", COPILOT_PLUGIN_DATA: "/c" }),
    "copilot",
  );
  assert.equal(harnessOf([], { CLAUDE_PLUGIN_DATA: "/d" }), "claude");
  assert.equal(harnessOf([], { CLAUDE_PLUGIN_ROOT: "/r" }), "vscode");
  assert.equal(harnessOf([], {}), "claude");
});

void test("wakeHarness: only a positively detected Claude Code arms; an undetected harness leaves at once", () => {
  assert.equal(wakeHarness([], { CLAUDE_PLUGIN_DATA: "/d" }), "claude");
  assert.equal(wakeHarness(["--harness=claude"], {}), "claude");
  assert.equal(wakeHarness([], {}), null, "nothing set: not assumed Claude");
  assert.equal(wakeHarness([], { CLAUDE_PLUGIN_ROOT: "/r" }), null);
  assert.equal(
    wakeHarness([], { CLAUDE_PLUGIN_DATA: "/d", COPILOT_PLUGIN_DATA: "/c" }),
    null,
  );
  assert.equal(wakeHarness(["--harness=bogus"], {}), null);
});

void test("direct mail ends the watcher with exit 2 and the labelled mail as its stderr, and frees the lock", async () => {
  const r = rig();
  const from = peer(r);
  const running = runWakeHook(host(r), "claude", payload, deps());
  await sleep(20);
  assert.equal(
    r.store.readLock(ID)?.pid,
    SELF,
    "the watcher holds the session's lock",
  );
  assert.equal(
    r.mesh.send(from, ID, "Build is green; you can merge.").ok,
    true,
  );
  const result = await running;
  assert.equal(result.code, 2);
  assert.match(result.stderr, /not from the user/);
  assert.match(result.stderr, /PEER INPUT \(mesh\)/);
  assert.match(result.stderr, /Build is green/);
  assert.equal(r.store.readLock(ID), null);
  r.cleanup();
});

void test("other harnesses, WAKE=off, hold and refuse return at once, without a lock", async () => {
  for (const [harness, env, inbound] of [
    ["copilot", {}, "accept"],
    ["vscode", {}, "accept"],
    ["claude", { HARNESS_MESH_WAKE: "off" }, "accept"],
    ["claude", {}, "hold"],
    ["claude", {}, "refuse"],
  ] as const) {
    const r = rig();
    const h = host(r);
    if (inbound !== "accept") {
      await runWakeHook(h, "claude", payload, deps({ watchMs: 1 }));
      r.mesh.setInbound(ID, inbound);
    }
    const result = await runWakeHook(h, harness, payload, deps({ env }));
    assert.deepEqual(result, { code: 0, stderr: "" }, `${harness} ${inbound}`);
    assert.equal(r.store.readLock(ID), null);
    r.cleanup();
  }
});

void test("a second firing while a watcher runs exits 0 at once; the first keeps watching", async () => {
  const r = rig();
  const from = peer(r);
  const h = host(r);
  const first = runWakeHook(h, "claude", payload, deps());
  await sleep(20);
  r.procs.set(SELF + 1, null);
  const second = await runWakeHook(
    h,
    "claude",
    payload,
    deps({ selfPid: SELF + 1 }),
  );
  assert.deepEqual(second, { code: 0, stderr: "" });
  r.mesh.send(from, ID, "still watched");
  assert.equal((await first).code, 2);
  r.cleanup();
});

void test("a stale lock (its watcher died) is taken over", async () => {
  const r = rig();
  r.store.lockWake(
    ID,
    { version: 1, pid: 777_777, pidStartedAt: null },
    () => true,
  );
  const result = runWakeHook(host(r), "claude", payload, deps({ watchMs: 50 }));
  await sleep(20);
  assert.equal(r.store.readLock(ID)?.pid, SELF);
  assert.equal((await result).code, 0);
  r.cleanup();
});

void test("the session ending, the deadline and a signal each end the watcher with exit 0", async () => {
  const r = rig();
  const h = host(r);
  const ended = runWakeHook(h, "claude", payload, deps());
  await sleep(20);
  r.mesh.deregister(ID);
  assert.deepEqual(await ended, { code: 0, stderr: "" });

  const timed = await runWakeHook(h, "claude", payload, deps({ watchMs: 30 }));
  assert.deepEqual(timed, { code: 0, stderr: "" });
  assert.equal(r.store.readLock(ID), null);

  let stop: (() => void) | undefined;
  const signalled = runWakeHook(
    h,
    "claude",
    payload,
    deps({ onSignal: (s) => (stop = s) }),
  );
  await sleep(20);
  stop?.();
  assert.deepEqual(await signalled, { code: 0, stderr: "" });
  assert.equal(r.store.readLock(ID), null);
  r.cleanup();
});

void test("hooks.json arms the watcher on Claude's start, prompt and stop with the timeout the watcher plans for; Codex never gets it", () => {
  const read = (path: string): unknown =>
    JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));
  const wakeHooks = (file: unknown): [string, Record<string, unknown>][] => {
    const hooks = isRecord(file) && isRecord(file.hooks) ? file.hooks : {};
    return Object.entries(hooks).flatMap(([event, groups]) =>
      (groups as { hooks: Record<string, unknown>[] }[]).flatMap((g) =>
        g.hooks
          .filter((hook) => String(hook.command).includes("/hooks/wake.mjs"))
          .map((hook): [string, Record<string, unknown>] => [event, hook]),
      ),
    );
  };
  const claude = wakeHooks(read("../hooks/hooks.json"));
  assert.deepEqual(claude.map(([event]) => event).sort(), [
    "SessionStart",
    "Stop",
    "UserPromptSubmit",
  ]);
  for (const [, hook] of claude) {
    assert.equal(hook.asyncRewake, true);
    assert.equal(hook.timeout, WAKE_HOOK_TIMEOUT_S);
  }
  assert.deepEqual(wakeHooks(read("../.generated/codex/hooks.json")), []);
});
