import assert from "node:assert/strict";
import {
  execFileSync,
  spawnSync,
  type SpawnSyncReturns,
} from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { stopCheck } from "../runtime/handlers/stop/stop-check.mjs";
import { verifyChangeEligibility } from "../runtime/handlers/stop/make-check.mjs";
import type { SyncRunner } from "../runtime/handlers/stop/runner.mjs";

const tmp = (): string => mkdtempSync(join(tmpdir(), "guard-test-"));
const LINT_ROOT = fileURLToPath(new URL("./.lint-test/", import.meta.url));

const stopRun =
  (
    calls: string[],
    make: {
      status: number | null;
      stderr?: string;
      stdout?: string;
      error?: Error;
    },
    git: { status: number | null; stdout?: string } = {
      status: 0,
      stdout: "x",
    },
    targets: readonly string[] = ["check"],
  ): SyncRunner =>
  (cmd: string, args: readonly string[]) => {
    calls.push(`${cmd} ${args.join(" ")}`);
    if (cmd === "git") {
      return {
        status: git.status,
        stdout: git.stdout ?? "",
        stderr: "",
        pid: 0,
        output: [],
        signal: null,
      };
    }
    if (args[0] === "-n") {
      const match = targets.includes(args[1] ?? "");
      return {
        status: match ? 0 : 2,
        stdout: "",
        stderr: "",
        pid: 0,
        output: [],
        signal: null,
      };
    }
    return {
      status: make.status,
      stdout: make.stdout ?? "",
      stderr: make.stderr ?? "",
      error: make.error,
      pid: 0,
      output: [],
      signal: null,
    };
  };

// The result gate. A registered run needs a trusted manifest: written to its own temp dir and made out of reach
// through the PrepareOptions probes (OUT_OF_REACH), as hooks/registration.test.mts does.
const TEMPLATE = ".acme/runs/{ticket_number}/result.json";
const RESULT_REL = ".acme/runs/12/result.json";

const gateRepo = (result?: unknown, rel: string = RESULT_REL): string => {
  const repo = tmp();
  execFileSync("git", ["init", "-q", repo]);
  if (result !== undefined) {
    mkdirSync(dirname(join(repo, rel)), { recursive: true });
    writeFileSync(
      join(repo, rel),
      typeof result === "string" ? result : JSON.stringify(result),
    );
  }
  process.env.CLAUDE_PLUGIN_DATA = tmp();
  return repo;
};

const OUT_OF_REACH = {
  writable: () => false,
  owner: () => false,
  readOnlyMount: () => false,
};
const manifest = (
  result: Record<string, unknown> | null = { file: TEMPLATE },
): string => {
  const p = join(tmp(), "run.json");
  writeFileSync(
    p,
    JSON.stringify({
      contract: 3,
      runner: "acme-runner",
      requires: result ? ["result-gate"] : [],
      ...(result ? { result } : {}),
    }),
  );
  return p;
};
const envFor = (
  m: string,
  extra: Record<string, string> = {},
): Record<string, string> => ({
  AGENT_RUN_MANIFEST: m,
  AGENT_RUN_ID: "run-1",
  AGENT_RUN_TICKET: "acme/app#12",
  ...extra,
});
const RUNTIME = envFor(manifest());

// stopCheck reads process.env, so a run is set there for these.
const withRunEnv = async (
  env: Record<string, string>,
  fn: () => Promise<void>,
): Promise<void> => {
  Object.assign(process.env, env);
  try {
    await fn();
  } finally {
    for (const k of Object.keys(env)) Reflect.deleteProperty(process.env, k);
    delete process.env.CLAUDE_PLUGIN_DATA;
  }
};
const realGit =
  (make: () => SyncRunner): SyncRunner =>
  (cmd, args, opts) =>
    cmd === "make"
      ? make()(cmd, args)
      : (spawnSync(
          cmd,
          args as string[],
          opts as object,
        ) as unknown as SpawnSyncReturns<string>);

void test("stop: a timed-out fingerprint is conservatively eligible without more git probes", () => {
  const calls: string[][] = [];
  const hangingGit: SyncRunner = (cmd, args) => {
    assert.equal(cmd, "git");
    calls.push([...args]);
    return {
      status: null,
      error: Object.assign(new Error("spawnSync git ETIMEDOUT"), {
        code: "ETIMEDOUT",
      }),
      stdout: "",
      stderr: "",
    } as unknown as SpawnSyncReturns<string>;
  };
  assert.deepEqual(verifyChangeEligibility("/r", hangingGit, {}), {
    eligible: true,
    fingerprint: null,
  });
  assert.deepEqual(
    calls.map(([command]) => command),
    ["rev-parse", "diff", "ls-files"],
  );
});

after(() => {
  rmSync(LINT_ROOT, { recursive: true, force: true });
});

delete process.env.GUARD_STOP_CHECK;
delete process.env.GUARD_STOP_TIMEOUT_MS;
for (const k of [
  "AGENT_RUN_ID",
  "AGENT_RUN_MANIFEST",
  "AGENT_RUN_TICKET",
  "AGENT_RUN_MODE",
  "GUARD_RESULT_GATE",
]) {
  Reflect.deleteProperty(process.env, k);
}

void test("stop: blocks once with the output tail when make check fails", async () => {
  const calls: string[] = [];
  const make = {
    status: 2,
    stdout: "ok\n".repeat(50) + "FAIL x\n",
    stderr: "",
  };
  const out = await stopCheck(
    { cwd: "/r" },
    stopRun(calls, make, { status: 2 }),
    { strain: () => null },
  );
  assert.ok(out);
  assert.equal(out.decision, "block");
  assert.match(out.reason ?? "", /make check failed[\s\S]*FAIL x$/);
  assert.deepEqual(out.hookSpecificOutput, {
    hookEventName: "Stop",
    decision: "block",
    reason: out.reason,
  });
  assert.ok((out.reason ?? "").split("\n").length <= 41);
  assert.deepEqual(
    calls.filter((c) => c.startsWith("make")),
    ["make -n check-fast", "make -n check", "make check"],
  );
});

void test("stop: a failure is reported with the failing target and its last line, scrubbed", async () => {
  const events: Record<string, unknown>[] = [];
  const make = {
    status: 2,
    stdout: "ok\n",
    stderr:
      "make[1]: *** [Makefile:3: test] Error 1\nAPI_TOKEN=supersecret leaked",
  };
  await stopCheck({ cwd: "/r" }, stopRun([], make, { status: 2 }), {
    strain: () => null,
    report: (e) => events.push(e),
  });
  assert.ok(events[0]);
  assert.equal(events[0].result, "fail");
  assert.equal(events[0].failed_target, "test");
  assert.equal(events[0].last_line, "API_TOKEN=*** leaked");
});

void test("stop: prefers make check-fast when the Makefile defines it", async () => {
  const calls: string[] = [];
  const make = { status: 2, stdout: "FAIL y\n", stderr: "" };
  const out = await stopCheck(
    { cwd: "/r" },
    stopRun(calls, make, { status: 2 }, ["check-fast", "check"]),
    { strain: () => null },
  );
  assert.match(out?.reason ?? "", /^make check-fast failed/);
  assert.deepEqual(
    calls.filter((c) => c.startsWith("make")),
    ["make -n check-fast", "make check-fast"],
  );
});

void test("stop: skips make check when the repo is unchanged since the last green run", async () => {
  const dir = tmp();
  process.env.CLAUDE_PLUGIN_DATA = dir;
  try {
    const calls: string[] = [];
    const run = stopRun(calls, { status: 0 });
    assert.equal(
      await stopCheck({ cwd: "/r" }, run, { strain: () => null }),
      null,
    );
    assert.equal(calls.filter((c) => c === "make check").length, 1);
    assert.equal(
      await stopCheck({ cwd: "/r" }, run, { strain: () => null }),
      null,
    );
    assert.equal(calls.filter((c) => c === "make check").length, 1);
    const changed = stopRun(calls, { status: 0 }, { status: 0, stdout: "y" });
    assert.equal(
      await stopCheck({ cwd: "/r" }, changed, { strain: () => null }),
      null,
    );
    assert.equal(calls.filter((c) => c === "make check").length, 2);
  } finally {
    delete process.env.CLAUDE_PLUGIN_DATA;
  }
});

void test("stop: a strained host or a check already running in the repo defers it, and the next stop runs it", async () => {
  const dir = tmp();
  process.env.CLAUDE_PLUGIN_DATA = dir;
  try {
    const calls: string[] = [];
    const events: Record<string, unknown>[] = [];
    const report = (e: Record<string, unknown>) => events.push(e);
    const out = await stopCheck({ cwd: "/r" }, stopRun(calls, { status: 0 }), {
      strain: () => "load 45",
      report,
    });
    assert.match(
      out?.systemMessage ?? "",
      /make check deferred \(host strained: load 45\)/,
    );
    assert.equal(calls.filter((c) => c === "make check").length, 0);

    const busy = async (cmd: string, args: readonly string[]) => {
      const busyOut = await stopCheck(
        { cwd: "/r" },
        stopRun(calls, { status: 0 }),
        { strain: () => null, report },
      );
      assert.match(busyOut?.systemMessage ?? "", /another stop check/);
      const res = stopRun(calls, { status: 0 })(cmd, args);
      return {
        status: res.status,
        stdout: res.stdout,
        stderr: res.stderr,
        timedOut: false,
      };
    };

    assert.equal(
      await stopCheck({ cwd: "/r" }, stopRun(calls, { status: 0 }), {
        exec: busy,
        strain: () => null,
        report,
      }),
      null,
    );
    assert.deepEqual(
      events.map((e) => e.result),
      ["deferred", "deferred", "pass"],
    );
    assert.equal(typeof events[2]?.duration_ms, "number");
  } finally {
    delete process.env.CLAUDE_PLUGIN_DATA;
  }
});

void test("stop: a timeout is deferred, not blocked, and never marks green", async () => {
  const dir = tmp();
  process.env.CLAUDE_PLUGIN_DATA = dir;
  process.env.GUARD_STOP_TIMEOUT_MS = "5000";
  try {
    const calls: string[] = [];
    const make = {
      status: null,
      error: Object.assign(new Error("spawnSync make ETIMEDOUT"), {
        code: "ETIMEDOUT",
      }),
    };
    const out = await stopCheck({ cwd: "/r" }, stopRun(calls, make), {
      strain: () => null,
    });
    assert.equal(out?.decision, undefined);
    assert.match(
      out?.systemMessage ?? "",
      /make check deferred \(did not finish within 5 s\)/,
    );
    await stopCheck({ cwd: "/r" }, stopRun(calls, { status: 0 }), {
      strain: () => null,
    });
    assert.equal(calls.filter((c) => c === "make check").length, 2);
  } finally {
    delete process.env.CLAUDE_PLUGIN_DATA;
    delete process.env.GUARD_STOP_TIMEOUT_MS;
  }
});

void test("stop: discovery and execution share one remaining timeout budget", async () => {
  const dir = tmp();
  process.env.CLAUDE_PLUGIN_DATA = dir;
  process.env.GUARD_STOP_TIMEOUT_MS = "10";
  process.env.GUARD_RESULT_GATE = "off";
  let now = 0;
  const calls: string[] = [];
  const timeouts: number[] = [];
  const run: SyncRunner = (cmd, args, opts) => {
    calls.push(`${cmd} ${args.join(" ")}`);
    const timeout =
      opts &&
      typeof opts === "object" &&
      "timeout" in opts &&
      typeof opts.timeout === "number"
        ? opts.timeout
        : undefined;
    if (timeout !== undefined) timeouts.push(timeout);
    now += 3;
    if (cmd === "make" && args[0] === "-n") {
      return {
        status: args[1] === "check" ? 0 : 2,
        stdout: "",
        stderr: "",
        pid: 0,
        output: [],
        signal: null,
      };
    }
    if (cmd === "make") {
      return {
        status: 0,
        stdout: "",
        stderr: "",
        pid: 0,
        output: [],
        signal: null,
      };
    }
    return {
      status: 0,
      stdout: "changed",
      stderr: "",
      pid: 0,
      output: [],
      signal: null,
    };
  };
  try {
    const out = await stopCheck({ cwd: "/r" }, run, {
      now: () => now,
      strain: () => null,
    });
    assert.match(
      out?.systemMessage ?? "",
      /make check deferred \(did not finish within 0 s\)/,
    );
    assert.equal(calls.includes("make check"), false);
    assert.ok(timeouts.every((timeout) => timeout > 0 && timeout <= 10));
  } finally {
    delete process.env.CLAUDE_PLUGIN_DATA;
    delete process.env.GUARD_STOP_TIMEOUT_MS;
    delete process.env.GUARD_RESULT_GATE;
  }
});

void test("stop: GUARD_STOP_CHECK=force runs it on a strained host", async () => {
  process.env.CLAUDE_PLUGIN_DATA = tmp();
  process.env.GUARD_STOP_CHECK = "force";
  try {
    const out = await stopCheck({ cwd: "/r" }, stopRun([], { status: 2 }), {
      strain: () => "load 45",
    });
    assert.equal(out?.decision, "block");
  } finally {
    delete process.env.CLAUDE_PLUGIN_DATA;
    delete process.env.GUARD_STOP_CHECK;
  }
});

void test("stop: GUARD_STOP_CHECK=off disables it", async () => {
  process.env.GUARD_STOP_CHECK = "off";
  try {
    assert.equal(
      await stopCheck({}, () => {
        assert.fail("must not run");
      }),
      null,
    );
  } finally {
    delete process.env.GUARD_STOP_CHECK;
  }
});

void test("result gate: runs before make check, and both reasons go in one block", async () => {
  const cwd = gateRepo();
  await withRunEnv(RUNTIME, async () => {
    const run = realGit(() =>
      stopRun([], { status: 2, stdout: "FAIL z\n" }, { status: 2 }),
    );
    const gateOpts = {
      ...OUT_OF_REACH,
      dataDir: process.env.CLAUDE_PLUGIN_DATA,
    };
    const events: Record<string, unknown>[] = [];
    const out = await stopCheck({ cwd }, run, {
      strain: () => null,
      report: (e) => events.push(e),
      gate: gateOpts,
    });
    assert.deepEqual(
      events.map((e) => `${String(e.target)}:${String(e.result)}`),
      ["result-gate:block", "check:fail"],
    );
    assert.ok(out);
    assert.equal(out.decision, "block");
    assert.match(
      out.reason ?? "",
      /^Run result gate \(block 1; an unattended run's stop stays blocked until the result passes\)[\s\S]*\n\nmake check failed[\s\S]*FAIL z$/,
    );
    assert.deepEqual(out.hookSpecificOutput, {
      hookEventName: "Stop",
      decision: "block",
      reason: out.reason,
    });
    const activeOut = await stopCheck({ cwd, stop_hook_active: true }, run, {
      strain: () => null,
      gate: gateOpts,
    });
    assert.match(
      activeOut?.reason ?? "",
      /^Run result gate \(block 2; an unattended run's stop stays blocked until the result passes\)[\s\S]*Fix the result file[\s\S]*\.$/,
    );
    // no cap: a third stop with the result still failing stays blocked
    const third = await stopCheck({ cwd, stop_hook_active: true }, run, {
      strain: () => null,
      gate: gateOpts,
    });
    assert.match(third?.reason ?? "", /^Run result gate \(block 3;/);
  });
});
