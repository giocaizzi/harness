import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { takeAgentNotes } from "../runtime/services/lifecycle.mjs";
import { readStdin } from "../runtime/services/stdin.mjs";
import { crashAnswer } from "../runtime/handlers/stop/make-check.mjs";
import { gateFailClosed } from "../runtime/handlers/stop/result-gate.mjs";
import { stopCheck } from "../runtime/handlers/stop/stop-check.mjs";
import type { SyncRunner } from "../runtime/handlers/stop/runner.mjs";

const sleep = (ms: number): Promise<void> =>
  new Promise((r) => setTimeout(r, ms));
const big = { deadlineMs: 20_000 };

void test("readStdin: a slow writer's chunks are joined, however far apart", async () => {
  const s = new PassThrough();
  const p = readStdin(s, big);
  for (const part of ['{"a":', '"b",', '"c":1}\n']) {
    s.write(part);
    await sleep(300);
  }
  s.end();
  assert.deepEqual(await p, { ok: true, text: '{"a":"b","c":1}\n' });
});

void test("readStdin: a large payload in small chunks arrives whole", async () => {
  const s = new PassThrough();
  const json = JSON.stringify({ x: "y".repeat(5 * 1024 * 1024) });
  const p = readStdin(s, big);
  const buf = Buffer.from(json);
  for (let i = 0; i < buf.length; i += 65536) {
    s.write(buf.subarray(i, i + 65536));
    await new Promise((r) => setImmediate(r));
  }
  s.end();
  const r = await p;
  assert.ok(r.ok);
  assert.equal(r.text.length, json.length);
  assert.doesNotThrow(() => JSON.parse(r.text));
});

void test("readStdin: a payload over the cap is refused", async () => {
  const s = new PassThrough();
  const p = readStdin(s, { ...big, maxBytes: 1024 });
  s.write("x".repeat(2048));
  const r = await p;
  assert.ok(!r.ok);
  assert.match(r.why, /over/);
});

void test("readStdin: the cap in the reason is derived from maxBytes", async () => {
  const s = new PassThrough();
  const p = readStdin(s, { ...big, maxBytes: 2 * 1024 * 1024 });
  s.write(Buffer.alloc(3 * 1024 * 1024));
  const r = await p;
  assert.ok(!r.ok);
  assert.equal(r.why, "input over 2 MiB");
});

void test("readStdin: partial JSON then end is returned as it came, empty then end is empty", async () => {
  const a = new PassThrough();
  const pa = readStdin(a, big);
  a.write('{"a":');
  a.end();
  assert.deepEqual(await pa, { ok: true, text: '{"a":' });

  const b = new PassThrough();
  const pb = readStdin(b, big);
  b.end();
  assert.deepEqual(await pb, { ok: true, text: "" });
});

void test("readStdin: complete JSON without a trailing newline, then end", async () => {
  const s = new PassThrough();
  const p = readStdin(s, big);
  s.write('{"a":1}');
  s.end();
  assert.deepEqual(await p, { ok: true, text: '{"a":1}' });
});

void test("readStdin: complete JSON with the stream left open resolves", async () => {
  const s = new PassThrough();
  const p = readStdin(s, big);
  s.write('{"a":{"b":1}');
  await sleep(50);
  s.write("}\n");
  assert.deepEqual(await p, { ok: true, text: '{"a":{"b":1}}\n' });
});

void test("readStdin: an object and its trailing newline in separate writes, left open, resolves", async () => {
  const s = new PassThrough();
  const p = readStdin(s, big);
  s.write('{"a":1}');
  await new Promise((r) => setImmediate(r));
  s.write("\n");
  assert.deepEqual(await p, { ok: true, text: '{"a":1}\n' });
});

void test("readStdin: a large object in many chunks ending in a brace, left open, resolves via the idle check", async () => {
  const s = new PassThrough();
  const json = JSON.stringify({ a: "}".repeat(4 * 1024 * 1024) });
  const p = readStdin(s, big);
  const buf = Buffer.from(json);
  for (let i = 0; i < buf.length; i += 65536) {
    s.write(buf.subarray(i, i + 65536));
    await new Promise((r) => setImmediate(r));
  }
  const r = await p;
  assert.ok(r.ok);
  assert.equal(r.text.length, json.length);
});

void test("readStdin: a stream that never completes times out", async () => {
  const s = new PassThrough();
  const p = readStdin(s, { deadlineMs: 100 });
  s.write('{"a":');
  const r = await p;
  assert.ok(!r.ok);
  assert.match(r.why, /within/);
});

void test("readStdin: an absolute hook deadline shortens its read budget", async () => {
  const s = new PassThrough();
  const p = readStdin(s, {
    deadlineMs: 1000,
    deadlineAt: Date.now() + 30,
  });
  s.write('{"a":');
  const r = await p;
  assert.ok(!r.ok);
  assert.match(r.why, /within 0\.0[0-3]\d? s/);
});

void test("readStdin: a stream error is a failure", async () => {
  const s = new PassThrough();
  const p = readStdin(s, big);
  s.write('{"a":');
  s.emit("error", new Error("boom"));
  const r = await p;
  assert.ok(!r.ok);
  assert.match(r.why, /could not be read/);
});

void test("readStdin: a multi-byte character split across chunks survives", async () => {
  const s = new PassThrough();
  const p = readStdin(s, big);
  const bytes = Buffer.from('{"a":"€"}');
  const cut = bytes.indexOf(0xe2) + 1;
  s.write(bytes.subarray(0, cut));
  await sleep(20);
  s.end(bytes.subarray(cut));
  assert.deepEqual(await p, { ok: true, text: '{"a":"€"}' });
});

// The emitted hooks as a harness runs them, over a real pipe.
const GUARD = fileURLToPath(new URL("./guard.mjs", import.meta.url));
const STOP = fileURLToPath(new URL("./stop.mjs", import.meta.url));

interface Ran {
  status: number | null;
  stdout: string;
  stderr: string;
}

const hook = (
  script: string,
  args: string[],
  chunks: string[],
  { gapMs = 0, end = true, env = {} } = {},
): Promise<Ran> =>
  new Promise((resolve, reject) => {
    const clean = Object.fromEntries(
      Object.entries(process.env).filter(([k]) => !k.startsWith("GUARD_")),
    );
    const child = spawn(process.execPath, [script, ...args], {
      env: {
        ...clean,
        GUARD_OTEL: "off",
        GUARD_STOP_CHECK: "off",
        AGENT_RUN_EVENTS_FILE: "",
        GUARD_UNATTENDED: "",
        CLAUDE_PLUGIN_DATA: mkdtempSync(join(tmpdir(), "guard-stdin-")),
        ...env,
      },
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d: Buffer) => (stdout += d.toString()));
    child.stderr.on("data", (d: Buffer) => (stderr += d.toString()));
    child.on("error", reject);
    child.on("close", (status) => {
      resolve({ status, stdout, stderr });
    });
    child.stdin.on("error", () => {
      // the hook may exit before reading it all
    });
    void (async () => {
      for (const c of chunks) {
        child.stdin.write(c);
        if (gapMs) await sleep(gapMs);
      }
      if (end) child.stdin.end();
    })();
  });

const claudeDeny = (r: Ran): { reason: string; decision: string } => {
  const o = JSON.parse(r.stdout) as {
    hookSpecificOutput: {
      hookEventName: string;
      permissionDecision: string;
      permissionDecisionReason: string;
    };
  };
  assert.equal(o.hookSpecificOutput.hookEventName, "PreToolUse");
  return {
    decision: o.hookSpecificOutput.permissionDecision,
    reason: o.hookSpecificOutput.permissionDecisionReason,
  };
};

void test("guard hook: an unreadable PreToolUse payload is denied in each harness's shape", async () => {
  for (const args of [
    ["PreToolUse"],
    ["PreToolUse", "--no-ask", "--harness=codex"],
  ]) {
    const r = await hook(GUARD, args, ['{"tool_name":"Bash","tool_input":']);
    assert.equal(r.status, 0, r.stderr);
    const d = claudeDeny(r);
    assert.equal(d.decision, "deny");
    assert.match(d.reason, /could not read/);
  }
  const agy = await hook(
    GUARD,
    ["PreToolUse", "--harness=antigravity"],
    ['{"toolCall":'],
  );
  assert.equal(agy.status, 0, agy.stderr);
  const a = JSON.parse(agy.stdout) as { decision: string; reason: string };
  assert.equal(a.decision, "deny");
  assert.match(a.reason, /could not read/);
});

void test("guard hook: empty and non-object PreToolUse payloads are denied", async () => {
  for (const body of [[], ["[]"], ["null"]]) {
    const r = await hook(GUARD, ["PreToolUse"], body);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(claudeDeny(r).decision, "deny");
  }
});

void test("guard hook: other events stay quiet on an unreadable payload", async () => {
  const r = await hook(GUARD, ["SessionStart"], ['{"session_id":']);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, "");
});

void test("guard hook: a payload that trickles in is judged whole", async () => {
  const payload = JSON.stringify({
    hook_event_name: "PreToolUse",
    tool_name: "Bash",
    tool_input: { command: 'git commit -m "bad title"' },
    cwd: tmpdir(),
    session_id: "s1",
  });
  const third = Math.ceil(payload.length / 3);
  const r = await hook(
    GUARD,
    ["PreToolUse"],
    [
      payload.slice(0, third),
      payload.slice(third, 2 * third),
      payload.slice(2 * third),
    ],
    { gapMs: 300 },
  );
  assert.equal(r.status, 0, r.stderr);
  const d = claudeDeny(r);
  assert.equal(d.decision, "deny");
  assert.match(d.reason, /not a Conventional Commit header/);
});

// A run whose registration cannot load (no manifest): the stop hook fails closed for it, as for any identified run.
const RUNTIME = { AGENT_RUN_ID: "run-1" };

void test("stop hook: a payload that never completes blocks an identified run, and lets a stop with no run go", async () => {
  // stdin stays open on a partial payload, so the reader runs out its deadline
  const [runtime, attended] = await Promise.all([
    hook(STOP, [], ['{"cwd":'], { end: false, env: RUNTIME }),
    hook(STOP, [], ['{"cwd":'], { end: false }),
  ]);
  assert.equal(runtime.status, 0, runtime.stderr);
  const o = JSON.parse(runtime.stdout) as { decision: string; reason: string };
  assert.equal(o.decision, "block");
  assert.match(o.reason, /^Run registration failed: AGENT_RUN_ID is set/);

  assert.equal(attended.status, 0, attended.stderr);
  assert.equal(attended.stdout, "");
});

void test("crashAnswer: a passed gate stays passed, a blocked gate keeps its block, an unfinished gate fails closed", () => {
  const input = { hook_event_name: "Stop" };
  const env = { ...RUNTIME } as NodeJS.ProcessEnv;
  assert.equal(crashAnswer({ done: true, reason: null }, env, input), null);
  const blocked = crashAnswer(
    { done: true, reason: "gate says no" },
    env,
    input,
  );
  assert.equal(blocked?.decision, "block");
  assert.equal(blocked.reason, "gate says no");
  assert.equal(blocked.hookSpecificOutput?.decision, "block");

  const open = crashAnswer({ done: false, reason: null }, env, input, "why");
  assert.equal(open?.decision, "block");
  assert.match(open.reason ?? "", /^Run registration failed: /);
  assert.equal(crashAnswer({ done: false, reason: null }, {}, input), null);
});

void test("gateFailClosed: a registered unattended run whose stop input cannot be read blocks, and the attended run passes", () => {
  const dir = mkdtempSync(join(tmpdir(), "guard-stdin-"));
  const m = join(dir, "run.json");
  writeFileSync(
    m,
    JSON.stringify({
      contract: 3,
      runner: "acme-runner",
      requires: ["result-gate"],
      result: { file: ".acme/runs/{ticket_number}/result.json" },
    }),
  );
  // a manifest made out of reach through the PrepareOptions probes, as session.test does
  const opts = {
    writable: () => false,
    owner: () => false,
    readOnlyMount: () => false,
    dataDir: mkdtempSync(join(tmpdir(), "guard-stdin-data-")),
  };
  const env = {
    AGENT_RUN_MANIFEST: m,
    AGENT_RUN_ID: "run-1",
    AGENT_RUN_TICKET: "acme/app#12",
  } as NodeJS.ProcessEnv;
  const input = { session_id: "s-unreadable" };
  assert.match(
    gateFailClosed(env, input, "stdin: payload never completed", opts) ?? "",
    /^Run result gate: could not check the result for run run-1 /,
  );
  assert.equal(
    gateFailClosed(
      { ...env, AGENT_RUN_MODE: "attended" },
      // another session: the run variables are pinned per session
      { session_id: "s-unreadable-attended" },
      "stdin: payload never completed",
      opts,
    ),
    null,
  );
});

void test("stopCheck: the gate's answer is reported before the make check starts", async () => {
  const saved = { ...process.env };
  for (const k of Object.keys(process.env)) {
    if (k.startsWith("GUARD_")) {
      Reflect.deleteProperty(process.env, k);
    }
  }
  try {
    const order: string[] = [];
    const run: SyncRunner = () => {
      order.push("run");
      return {
        status: 1,
        stdout: "",
        stderr: "",
      } as unknown as ReturnType<SyncRunner>;
    };
    await stopCheck({ cwd: tmpdir() }, run, {
      onGate: (reason) => order.push(`gate:${String(reason)}`),
    });
    assert.equal(order[0], "gate:null");
    assert.ok(order.includes("run"));
  } finally {
    Object.assign(process.env, saved);
  }
});

// The branch lifecycle reminder in the stop answer.
const noMake: SyncRunner = () =>
  ({ status: 1, stdout: "", stderr: "" }) as unknown as ReturnType<SyncRunner>;

async function cleanEnv<T>(fn: () => Promise<T>): Promise<T> {
  const saved = { ...process.env };
  for (const k of Object.keys(process.env)) {
    if (k.startsWith("GUARD_")) {
      Reflect.deleteProperty(process.env, k);
    }
  }
  try {
    return await fn();
  } finally {
    Object.assign(process.env, saved);
  }
}

const found = {
  key: "feat/x@abc",
  message: "`feat/x` has 1 commit(s) origin does not have: push them.",
};

void test("stopCheck: the lifecycle reminder is the systemMessage, once per session and branch head, and queues a note", async () => {
  await cleanEnv(async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "guard-stop-"));
    const shown: Record<string, unknown>[] = [];
    const reminder = {
      dataDir,
      lookup: () => found,
      onReminder: (a: Record<string, unknown>) => shown.push(a),
    };
    const input = { cwd: tmpdir(), session_id: "s-remind" };
    const first = await stopCheck(input, noMake, { reminder });
    assert.deepEqual(first, { systemMessage: found.message });
    assert.equal(shown.length, 1);
    assert.equal(shown[0]?.rule, "branch-lifecycle");
    assert.deepEqual(takeAgentNotes(dataDir, "s-remind"), [found.message]);
    // the same branch head again, and the same session: nothing
    assert.equal(await stopCheck(input, noMake, { reminder }), null);
    assert.equal(shown.length, 1);
    // a new head is a new reminder
    const moved = {
      ...reminder,
      lookup: () => ({ ...found, key: "feat/x@def" }),
    };
    assert.notEqual(await stopCheck(input, noMake, { reminder: moved }), null);
    // another session is reminded again
    const other = await stopCheck({ ...input, session_id: "s-other" }, noMake, {
      reminder,
    });
    assert.equal(other?.systemMessage, found.message);
  });
});

void test("stopCheck: the reminder follows an existing systemMessage and never blocks", async () => {
  await cleanEnv(async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "guard-stop-"));
    const hasTarget: SyncRunner = (cmd, args) =>
      cmd === "make" && args[0] === "-n"
        ? ({
            status: 0,
            stdout: "",
            stderr: "",
          } as unknown as ReturnType<SyncRunner>)
        : noMake(cmd, args);
    const out = await stopCheck({ cwd: tmpdir() }, hasTarget, {
      reminder: { dataDir, lookup: () => found },
      strain: () => "load 99",
    });
    assert.match(
      out?.systemMessage ?? "",
      /^make check-fast deferred \(host strained: load 99\)[^\n]*\n`feat\/x`/,
    );
    assert.equal(out?.decision, undefined);
  });
});

void test("stopCheck: a failing make check is returned as the block it is, without the reminder", async () => {
  await cleanEnv(async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "guard-stop-"));
    const hasTarget: SyncRunner = (cmd, args) =>
      cmd === "make" && args[0] === "-n"
        ? ({
            status: 0,
            stdout: "",
            stderr: "",
          } as unknown as ReturnType<SyncRunner>)
        : noMake(cmd, args);
    const out = await stopCheck({ cwd: tmpdir() }, hasTarget, {
      exec: () =>
        Promise.resolve({
          status: 1,
          stdout: "boom",
          stderr: "",
          timedOut: false,
        }),
      strain: () => null,
      reminder: { dataDir, lookup: () => found },
    });
    assert.equal(out?.decision, "block");
    assert.equal(out.systemMessage, undefined);
  });
});

void test("stopCheck: a failing lookup, reminder false and a subagent stop leave the answer unchanged", async () => {
  await cleanEnv(async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "guard-stop-"));
    const boom = {
      dataDir,
      lookup: () => {
        throw new Error("git exploded");
      },
    };
    assert.equal(
      await stopCheck({ cwd: tmpdir() }, noMake, { reminder: boom }),
      null,
    );
    assert.equal(
      await stopCheck({ cwd: tmpdir() }, noMake, { reminder: false }),
      null,
    );
    assert.equal(
      await stopCheck({ cwd: tmpdir(), agent_id: "a1" }, noMake, {
        reminder: { dataDir, lookup: () => found },
      }),
      null,
    );
  });
});

const STOP_SCRIPT = fileURLToPath(new URL("./stop.mjs", import.meta.url));

function runStopScript(
  args: string[],
  payload: Record<string, unknown>,
  env: Record<string, string>,
): Record<string, unknown> {
  const r = spawnSync(process.execPath, [STOP_SCRIPT, ...args], {
    input: JSON.stringify(payload),
    encoding: "utf8",
    env: {
      ...process.env,
      GUARD_OTEL: "off",
      GUARD_STOP_CHECK: "off",
      GUARD_LIFECYCLE: "on",
      ...env,
    },
  });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout ? (JSON.parse(r.stdout) as Record<string, unknown>) : {};
}

// A clone on a feature branch with one commit origin does not have.
function unpushedRepo(): string {
  const root = mkdtempSync(join(tmpdir(), "guard-stop-repo-"));
  const g = (cwd: string, ...a: string[]): void => {
    const r = spawnSync("git", a, { cwd, encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
  };
  g(root, "init", "--bare", "-b", "main", "origin.git");
  g(root, "clone", "origin.git", "work");
  const work = join(root, "work");
  g(work, "config", "user.email", "a@example.com");
  g(work, "config", "user.name", "a");
  g(work, "config", "commit.gpgsign", "false");
  g(work, "commit", "--allow-empty", "-m", "init");
  g(work, "push", "origin", "HEAD:main");
  g(work, "switch", "-c", "feat/x");
  g(work, "commit", "--allow-empty", "-m", "work");
  return work;
}

void test("stop.mjs --reminder-only: a driver subagent gets the reminder, a worker or an unlabelled one does not, and no gate runs", () => {
  const cwd = unpushedRepo();
  const data = mkdtempSync(join(tmpdir(), "guard-stop-data-"));
  const env = { CLAUDE_PLUGIN_DATA: data };
  const base = { hook_event_name: "SubagentStop", cwd, agent_id: "a1" };
  const only = (extra: Record<string, unknown>, more = {}) =>
    runStopScript(
      ["--reminder-only"],
      { ...base, ...extra },
      { ...env, ...more },
    );
  assert.deepEqual(only({ agent_type: "worker", session_id: "r1" }), {});
  assert.deepEqual(only({ session_id: "r1" }), {});
  const driver = only({ agent_type: "dev-tools:driver", session_id: "r1" });
  assert.match(
    String(driver.systemMessage),
    /^`feat\/x` has 1 commit\(s\) origin does not have: push them/,
  );
  assert.equal(driver.decision, undefined);
  assert.equal(driver.hookSpecificOutput, undefined);
  assert.equal(takeAgentNotes(data, "r1").length, 1);
  // once per session and head
  assert.deepEqual(only({ agent_type: "driver", session_id: "r1" }), {});
  // switched off
  assert.deepEqual(
    only(
      { agent_type: "driver", session_id: "r2" },
      { GUARD_LIFECYCLE: "off" },
    ),
    {},
  );
});

void test("stop.mjs: Stop carries the reminder as systemMessage for Claude Code and Codex, and only a note for Antigravity", () => {
  const cwd = unpushedRepo();
  const data = mkdtempSync(join(tmpdir(), "guard-stop-data-"));
  const env = { CLAUDE_PLUGIN_DATA: data };
  const stop = (args: string[], session_id: string) =>
    runStopScript(args, { hook_event_name: "Stop", cwd, session_id }, env);
  const claude = stop([], "c1");
  assert.match(String(claude.systemMessage), /^`feat\/x` has 1 commit/);
  assert.equal(claude.decision, undefined);
  assert.deepEqual(Object.keys(stop(["--harness=codex"], "c2")), [
    "systemMessage",
  ]);
  assert.deepEqual(stop(["--harness=antigravity"], "c3"), {});
  assert.equal(takeAgentNotes(data, "c3").length, 1);
});
