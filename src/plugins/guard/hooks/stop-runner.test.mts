import assert from "node:assert/strict";
import {
  execFileSync,
  type SpawnSyncReturns,
  spawnSync,
} from "node:child_process";
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  rmSync,
  readFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { lintFile } from "../runtime/services/lint.mjs";
import { runDetached, fingerprint } from "../runtime/handlers/stop/runner.mjs";
import { resultGate } from "../runtime/handlers/stop/result-gate.mjs";
import { stopCheck } from "../runtime/handlers/stop/stop-check.mjs";
import type { CheckerOpts } from "../runtime/handlers/stop/result-gate.mjs";
import type { SyncRunner } from "../runtime/handlers/stop/runner.mjs";
import type { HookInput } from "../runtime/types.mjs";

const tmp = (): string => mkdtempSync(join(tmpdir(), "guard-test-"));
const LINT_ROOT = fileURLToPath(new URL("./.lint-test/", import.meta.url));
const lintTmp = (): string => {
  mkdirSync(LINT_ROOT, { recursive: true });
  return mkdtempSync(join(LINT_ROOT, "x-"));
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

const validResult = (over: Record<string, unknown> = {}) => ({
  schema: 2,
  ticket: "acme/app#12",
  run_id: "run-1",
  end_state: "done",
  reason: "",
  reason_code: null,
  phases: [
    {
      name: "gate",
      started_at: "2026-10-25T10:00:00Z",
      ended_at: "2026-10-25T10:01:00Z",
    },
  ],
  finished_at: "2026-10-25T10:02:00Z",
  ...over,
});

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
const ATTENDED = { ...RUNTIME, AGENT_RUN_MODE: "attended" };

const gate = (
  input: HookInput,
  env: NodeJS.ProcessEnv,
  run?: SyncRunner,
  onEvent?: (attrs: Record<string, unknown>) => void,
  opts: CheckerOpts = {},
): Promise<string | null> =>
  resultGate(input, run, env, onEvent, {
    ...OUT_OF_REACH,
    dataDir: process.env.CLAUDE_PLUGIN_DATA,
    ...opts,
  });
const gitFails: SyncRunner = () =>
  ({
    status: 128,
    stdout: "",
    stderr: "",
  }) as unknown as SpawnSyncReturns<string>;

// A checker module written into its own temp dir, and a registration that names it.
const checkerFile = (body: string): string => {
  const p = join(tmp(), "checker.mjs");
  writeFileSync(p, body);
  return p;
};
const passes = "export const resultErrors = () => []";
const strictEnv = (
  checker: string,
  extra: Record<string, string> = {},
): Record<string, string> =>
  envFor(manifest({ file: TEMPLATE, checker }), extra);
const STRICT = strictEnv(checkerFile(passes));

const UNATTENDED_HEAD = (n: number): RegExp =>
  new RegExp(
    `^Run result gate \\(block ${String(n)}; an unattended run's stop stays blocked until the result passes\\)`,
  );

const UNATTENDED_BLOCK =
  /^Run result gate: could not check the result for run run-1 \((.*)\); an unattended run never fails open, so the stop stays blocked\.$/;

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

const docsRepo = () => {
  const dir = tmp();
  const git = (...args: readonly string[]) =>
    execFileSync(
      "git",
      ["-c", "user.email=a@b", "-c", "user.name=a", ...args],
      { cwd: dir, stdio: "ignore" },
    );
  git("init", "-q");
  mkdirSync(join(dir, "src"));
  mkdirSync(join(dir, "docs"));
  writeFileSync(join(dir, "Makefile"), "check:\n\t@true\n");
  writeFileSync(join(dir, "src", "a.py"), "a = 1\n");
  writeFileSync(join(dir, "README.md"), "# r\n");
  git("add", ".");
  git("commit", "-q", "-m", "init");
  const checks: string[] = [];
  const run: SyncRunner = (cmd, args, opts) => {
    if (cmd !== "make") {
      return spawnSync(
        cmd,
        args as string[],
        opts as object,
      ) as unknown as SpawnSyncReturns<string>;
    }
    if (args[0] === "-n") {
      return {
        status: args[1] === "check" ? 0 : 2,
        stdout: "",
        stderr: "",
      } as unknown as SpawnSyncReturns<string>;
    }
    checks.push(args[0] ?? "");
    return {
      status: 0,
      stdout: "",
      stderr: "",
    } as unknown as SpawnSyncReturns<string>;
  };
  const stop = () => stopCheck({ cwd: dir }, run, { strain: () => null });
  return {
    dir,
    git,
    checks,
    stop,
    write: (p: string, s: string) => {
      mkdirSync(dirname(join(dir, p)), { recursive: true });
      writeFileSync(join(dir, p), s);
    },
  };
};

const withData = async (fn: () => Promise<void>): Promise<void> => {
  process.env.CLAUDE_PLUGIN_DATA = tmp();
  try {
    await fn();
  } finally {
    delete process.env.CLAUDE_PLUGIN_DATA;
  }
};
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

void test("stop: passes when stop_hook_active, no check target, no make, or green", async () => {
  process.env.CLAUDE_PLUGIN_DATA = tmp();
  try {
    const never: SyncRunner = () => {
      assert.fail("must not run");
    };
    assert.equal(await stopCheck({ stop_hook_active: true }, never), null);
    const failRunner: SyncRunner = () =>
      ({
        status: 2,
        stdout: "",
        stderr: "",
      }) as unknown as SpawnSyncReturns<string>;
    assert.equal(await stopCheck({}, failRunner), null);
    const errRunner: SyncRunner = () =>
      ({
        status: null,
        error: new Error("ENOENT"),
        stdout: "",
        stderr: "",
      }) as unknown as SpawnSyncReturns<string>;
    assert.equal(await stopCheck({}, errRunner), null);
    const okRunner: SyncRunner = () =>
      ({
        status: 0,
        stdout: "",
        stderr: "",
      }) as unknown as SpawnSyncReturns<string>;
    assert.equal(await stopCheck({}, okRunner, { strain: () => null }), null);
  } finally {
    delete process.env.CLAUDE_PLUGIN_DATA;
  }
});

void test("result gate: off, a subagent, no run or a registration without a result pass; an attended run passes without a git checkout", async () => {
  try {
    const cwd = gateRepo();
    assert.equal(
      await gate({ cwd }, { ...RUNTIME, GUARD_RESULT_GATE: "off" }),
      null,
    );
    assert.equal(await gate({ cwd, agent_id: "a1" }, RUNTIME), null);
    assert.equal(
      await gate({ cwd, hook_event_name: "SubagentStop" }, RUNTIME),
      null,
    );
    assert.equal(await gate({ cwd }, {}), null);
    assert.equal(await gate({ cwd }, envFor(manifest(null))), null);
    assert.equal(await gate({ cwd }, ATTENDED, gitFails), null);
    const events: Record<string, unknown>[] = [];
    const assertFail: SyncRunner = () => {
      assert.fail("an attended gate error fails open");
    };
    assert.equal(
      await gate({ cwd }, ATTENDED, assertFail, (e) => events.push(e)),
      null,
    );
    assert.deepEqual(
      events.map((e) => [e.result, e.target]),
      [["error", "result-gate"]],
    );
  } finally {
    delete process.env.CLAUDE_PLUGIN_DATA;
  }
});

void test("result gate: an unattended run never fails open on a missing checkout or a throwing runner", async () => {
  try {
    const cwd = gateRepo();
    const gitOut = await gate({ cwd }, RUNTIME, gitFails);
    assert.match(gitOut ?? "", UNATTENDED_BLOCK);
    assert.match(gitOut ?? "", /git rev-parse failed/);
    const events: Record<string, unknown>[] = [];
    const throwing: SyncRunner = () => {
      throw new Error("spawn failed token=abc123");
    };
    const out = await gate({ cwd }, RUNTIME, throwing, (e) => events.push(e));
    assert.match(out ?? "", UNATTENDED_BLOCK);
    assert.match(out ?? "", /token=\*\*\*/);
    assert.deepEqual(
      events.map((e) => [e.result, e.target]),
      [["error", "result-gate"]],
    );
    // these blocks are not counted: the first result block is still number 1
    assert.match((await gate({ cwd }, RUNTIME)) ?? "", UNATTENDED_HEAD(1));
  } finally {
    delete process.env.CLAUDE_PLUGIN_DATA;
  }
});

void test("result gate: a failing make check never denies a stop, whether or not the gate blocked", async () => {
  const cwd = gateRepo();
  await withRunEnv(RUNTIME, async () => {
    const run: SyncRunner = (cmd, args, opts) => {
      if (cmd === "make") throw new Error("make exploded");
      return spawnSync(
        cmd,
        args as string[],
        opts as object,
      ) as unknown as SpawnSyncReturns<string>;
    };
    const gateOpts = {
      ...OUT_OF_REACH,
      dataDir: process.env.CLAUDE_PLUGIN_DATA,
    };
    const out = await stopCheck({ cwd }, run, {
      strain: () => null,
      gate: gateOpts,
    });
    assert.equal(out?.decision, "block");
    assert.match(out.reason ?? "", /^Run result gate \(block 1;/);
    // the gate passed: a later make error does not deny the stop
    const ok = gateRepo(validResult());
    assert.equal(
      await stopCheck({ cwd: ok }, run, { strain: () => null, gate: gateOpts }),
      null,
    );
    delete process.env.AGENT_RUN_ID;
    delete process.env.AGENT_RUN_MANIFEST;
    assert.equal(
      await stopCheck({ cwd }, run, { strain: () => null, gate: gateOpts }),
      null,
    );
  });
});

void test("result gate: strict mode never fails open on an internal error", async () => {
  try {
    const cwd = gateRepo();
    const events: Record<string, unknown>[] = [];
    const throwing: SyncRunner = () => {
      throw new Error("spawn failed token=abc123");
    };
    const out = await gate({ cwd }, STRICT, throwing, (e) => events.push(e));
    assert.match(
      out ?? "",
      /^Run result gate: could not check the result for run run-1 \(spawn failed token=\*\*\*\); the registration names a result checker, so the stop stays blocked\.$/,
    );
    assert.deepEqual(
      events.map((e) => e.result),
      ["error"],
    );
    assert.match(
      (await gate({ cwd }, STRICT, gitFails)) ?? "",
      /could not check the result for run run-1 \(git rev-parse failed\)/,
    );
    // the counter cannot be written: a file where the data dir should be
    const blocked = gateRepo();
    writeFileSync(
      join(process.env.CLAUDE_PLUGIN_DATA ?? "", "result-gate"),
      "",
    );
    assert.match(
      (await gate({ cwd: blocked }, STRICT)) ?? "",
      /^Run result gate: could not check the result/,
    );
    // exempt stops stay free, and an attended run without a checker still fails open
    assert.equal(await gate({ cwd, agent_id: "a" }, STRICT, throwing), null);
    assert.equal(await gate({ cwd }, ATTENDED, throwing), null);
  } finally {
    delete process.env.CLAUDE_PLUGIN_DATA;
  }
});

void test("lint: shellcheck findings come back as context; clean, missing tool or other files pass", () => {
  const dir = lintTmp();
  const sh = join(dir, "a.sh");
  const md = join(dir, "a.md");
  writeFileSync(sh, "echo $x\n");
  writeFileSync(md, "# x\n");
  const findings: SyncRunner = () =>
    ({
      status: 1,
      stdout: "SC2086: quote this\n",
      stderr: "",
    }) as unknown as SpawnSyncReturns<string>;
  const out = lintFile(
    { tool_name: "Edit", tool_input: { file_path: sh } },
    findings,
  );
  assert.ok(out);
  assert.match(out.hookSpecificOutput.additionalContext ?? "", /SC2086/);
  assert.equal(out.hookSpecificOutput.hookEventName, "PostToolUse");
  assert.equal(out.additionalContext, out.hookSpecificOutput.additionalContext);
  assert.match(
    lintFile({ tool_name: "create", tool_input: { path: sh } }, findings)
      ?.additionalContext ?? "",
    /a\.sh/,
  );
  const okRunner: SyncRunner = () =>
    ({
      status: 0,
      stdout: "",
      stderr: "",
    }) as unknown as SpawnSyncReturns<string>;
  assert.equal(
    lintFile({ tool_name: "Write", tool_input: { file_path: sh } }, okRunner),
    null,
  );
  const errRunner: SyncRunner = () =>
    ({
      status: null,
      error: new Error("ENOENT"),
      stdout: "",
      stderr: "",
    }) as unknown as SpawnSyncReturns<string>;
  assert.equal(
    lintFile({ tool_name: "Write", tool_input: { file_path: sh } }, errRunner),
    null,
  );
  assert.equal(
    lintFile({ tool_name: "Write", tool_input: { file_path: md } }, findings),
    null,
  );
  assert.equal(
    lintFile(
      { tool_name: "Write", tool_input: { file_path: join(dir, "gone.sh") } },
      findings,
    ),
    null,
  );
  assert.equal(
    lintFile(
      { tool_name: "read_file", tool_input: { filePath: sh } },
      findings,
    ),
    null,
  );
});

void test("lint: one 50 second budget is shared across edited scripts", () => {
  const dir = lintTmp();
  const files = ["a.sh", "b.sh", "c.sh"].map((name) => {
    const file = join(dir, name);
    writeFileSync(file, "echo hello\n");
    return file;
  });
  let now = 0;
  const timeouts: number[] = [];
  const run: SyncRunner = (_cmd, _args, opts) => {
    const timeout =
      opts &&
      typeof opts === "object" &&
      "timeout" in opts &&
      typeof opts.timeout === "number"
        ? opts.timeout
        : undefined;
    if (timeout !== undefined) timeouts.push(timeout);
    now += 30_000;
    return {
      status: 1,
      stdout: "SC2086: quote this\n",
      stderr: "",
    } as unknown as SpawnSyncReturns<string>;
  };
  const result = lintFile(
    { tool_name: "Write", tool_input: { paths: files }, cwd: dir },
    run,
    "linux",
    {},
    () => now,
  );
  assert.equal(timeouts.length, 2);
  assert.deepEqual(timeouts, [50_000, 20_000]);
  assert.match(result?.additionalContext ?? "", /a\.sh/);
  assert.match(result?.additionalContext ?? "", /b\.sh/);
  assert.doesNotMatch(result?.additionalContext ?? "", /c\.sh/);
});

void test("lint: VS Code and apply_patch spellings of the edited files", () => {
  const dir = lintTmp();
  const sh = join(dir, "a.sh");
  const findings: SyncRunner = () =>
    ({
      status: 1,
      stdout: "SC2086\n",
      stderr: "",
    }) as unknown as SpawnSyncReturns<string>;
  writeFileSync(sh, "echo $x\n");
  for (const [tool_name, tool_input] of [
    ["create_file", { filePath: sh }],
    ["replace_string_in_file", { filePath: sh }],
    [
      "multi_replace_string_in_file",
      { replacements: [{ filePath: sh }, { filePath: sh }] },
    ],
    [
      "Edit",
      "*** Begin Patch\n*** Update File: a.sh\n@@\n-x\n+y\n*** End Patch\n",
    ],
    [
      "apply_patch",
      { input: `*** Begin Patch\n*** Add File: ${sh}\n+y\n*** End Patch\n` },
    ],
  ] as const) {
    const out = lintFile({ tool_name, tool_input, cwd: dir }, findings);
    assert.equal(
      out?.additionalContext.match(/Lint findings/g)?.length,
      1,
      tool_name,
    );
  }
});

void test("lint: .ps1 goes to PSScriptAnalyzer through pwsh, powershell on Windows", () => {
  const dir = lintTmp();
  const ps1 = join(dir, "a.ps1");
  writeFileSync(ps1, "Write-Host x\n");
  let used: (string | undefined)[] | undefined;
  const run: SyncRunner = (cmd, _args, opts) => {
    const envObj = (opts as { env?: { GUARD_LINT_FILE?: string } } | undefined)
      ?.env;
    used = [cmd, envObj?.GUARD_LINT_FILE];
    return {
      status: 0,
      stdout: "RuleName : PSAvoidUsingWriteHost\n",
      stderr: "",
    } as unknown as SpawnSyncReturns<string>;
  };
  assert.match(
    lintFile(
      { tool_name: "Edit", tool_input: { file_path: ps1 } },
      run,
      "darwin",
    )?.hookSpecificOutput.additionalContext ?? "",
    /PSAvoidUsingWriteHost/,
  );
  assert.deepEqual(used, ["pwsh", ps1]);
  lintFile({ tool_name: "Edit", tool_input: { file_path: ps1 } }, run, "win32");
  assert.ok(used);
  assert.equal(used[0], "powershell");
});

void test(
  "stop: make runs without a terminal, so a recipe reading /dev/tty fails at once",
  { skip: process.platform === "win32" },
  async () => {
    const started = Date.now();
    const r = await runDetached("sh", ["-c", "read x < /dev/tty"], {
      cwd: tmp(),
      timeout: 20_000,
    });
    assert.notEqual(r.status, 0);
    assert.equal(r.timedOut, false);
    assert.ok(Date.now() - started < 10_000);
  },
);

void test(
  "stop: a timeout kills the whole process group, grandchildren included",
  { skip: process.platform === "win32" },
  async () => {
    const dir = tmp();
    const r = await runDetached(
      "sh",
      ["-c", "sleep 60 & echo $! > pid; wait"],
      { cwd: dir, timeout: 500 },
    );
    assert.equal(r.timedOut, true);
    const pid = Number(readFileSync(join(dir, "pid"), "utf8"));
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.throws(() => process.kill(pid, 0));
  },
);

void test("stop: a timeout resolves at once even when a surviving grandchild keeps the pipes open", async () => {
  const dir = tmp();
  const middle =
    "const c = require('child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 10000)'], { stdio: ['ignore', 'inherit', 'inherit'], detached: true }); require('fs').writeFileSync('pid', String(c.pid)); c.unref()";
  const started = Date.now();
  const r = await runDetached(process.execPath, ["-e", middle], {
    cwd: dir,
    timeout: 500,
  });
  try {
    assert.equal(r.timedOut, true);
    assert.ok(
      Date.now() - started < 5000,
      "resolved after " + String(Date.now() - started) + " ms",
    );
  } finally {
    try {
      process.kill(Number(readFileSync(join(dir, "pid"), "utf8")));
    } catch {}
  }
});

void test("stop: the fingerprint changes when an untracked file changes", () => {
  const dir = tmp();
  const git = (...args: readonly string[]) =>
    execFileSync("git", args, { cwd: dir, stdio: "ignore" });
  git("init", "-q");
  git(
    "-c",
    "user.email=a@b",
    "-c",
    "user.name=a",
    "commit",
    "-q",
    "--allow-empty",
    "-m",
    "init",
  );
  writeFileSync(join(dir, "new.py"), "a = 1\n");
  const before = fingerprint(dir);
  writeFileSync(join(dir, "new.py"), "a = 2\n");
  assert.ok(before);
  assert.notEqual(fingerprint(dir), before);
});

void test("stop: fingerprint Git timeouts fall back to no fingerprint", () => {
  const calls: { args: readonly string[]; timeout: number | undefined }[] = [];
  const hangingGit: SyncRunner = (_cmd, args, opts) => {
    let timeout: number | undefined;
    if (
      typeof opts === "object" &&
      opts !== null &&
      "timeout" in opts &&
      typeof opts.timeout === "number"
    ) {
      timeout = opts.timeout;
    }
    calls.push({ args, timeout });
    return {
      status: null,
      error: Object.assign(new Error("spawnSync git ETIMEDOUT"), {
        code: "ETIMEDOUT",
      }),
      stdout: "",
      stderr: "",
    } as unknown as SpawnSyncReturns<string>;
  };
  const started = Date.now();
  assert.equal(fingerprint(tmp(), hangingGit), null);
  assert.ok(Date.now() - started < 1000);
  assert.deepEqual(
    calls.map(({ args }) => args[0]),
    ["rev-parse", "diff", "ls-files"],
  );
  assert.ok(
    calls.every(
      ({ timeout }) => timeout !== undefined && timeout > 0 && timeout <= 5000,
    ),
  );
});

void test("stop: hashing untracked files also has a bounded Git timeout", () => {
  const calls: { args: readonly string[]; timeout: number | undefined }[] = [];
  const hangingHash: SyncRunner = (_cmd, args, opts) => {
    let timeout: number | undefined;
    if (
      typeof opts === "object" &&
      opts !== null &&
      "timeout" in opts &&
      typeof opts.timeout === "number"
    ) {
      timeout = opts.timeout;
    }
    calls.push({ args, timeout });
    return {
      status: args[0] === "hash-object" ? null : 0,
      error:
        args[0] === "hash-object"
          ? Object.assign(new Error("spawnSync git ETIMEDOUT"), {
              code: "ETIMEDOUT",
            })
          : undefined,
      stdout: args[0] === "ls-files" ? "untracked.txt\0" : "",
      stderr: "",
    } as unknown as SpawnSyncReturns<string>;
  };
  assert.equal(fingerprint(tmp(), hangingHash), null);
  assert.deepEqual(
    calls.map(({ args }) => args[0]),
    ["rev-parse", "diff", "ls-files", "hash-object"],
  );
  assert.ok(
    calls.every(
      ({ timeout }) => timeout !== undefined && timeout > 0 && timeout <= 5000,
    ),
  );
});

void test("stop: timed-out or failed Windows taskkill kills the child and settles", async () => {
  const failures = [
    {
      status: null,
      error: Object.assign(new Error("spawnSync taskkill ETIMEDOUT"), {
        code: "ETIMEDOUT",
      }),
    },
    { status: 1 },
  ];
  for (const failure of failures) {
    const taskkillCalls: {
      args: readonly string[];
      timeout: number | undefined;
    }[] = [];
    const failingTaskkill: SyncRunner = (_cmd, args, opts) => {
      let timeout: number | undefined;
      if (
        typeof opts === "object" &&
        opts !== null &&
        "timeout" in opts &&
        typeof opts.timeout === "number"
      ) {
        timeout = opts.timeout;
      }
      taskkillCalls.push({ args, timeout });
      return {
        ...failure,
        stdout: "",
        stderr: "",
      } as unknown as SpawnSyncReturns<string>;
    };
    const cwd = tmp();
    const started = Date.now();
    const result = await runDetached(
      process.execPath,
      [
        "-e",
        "require('node:fs').writeFileSync('child.pid', String(process.pid)); setTimeout(() => {}, 10000)",
      ],
      {
        cwd,
        timeout: 250,
        hostPlatform: "win32",
        syncRunner: failingTaskkill,
      },
    );
    assert.equal(result.timedOut, true);
    assert.equal(result.status, null);
    assert.ok(Date.now() - started < 2000);
    assert.equal(taskkillCalls.length, 1);
    const taskkillCall = taskkillCalls[0];
    assert.ok(taskkillCall);
    assert.deepEqual(taskkillCall.args.slice(0, 1), ["/pid"]);
    assert.deepEqual(taskkillCall.args.slice(2), ["/T", "/F"]);
    const taskkillTimeout = taskkillCall.timeout;
    assert.ok(
      taskkillTimeout !== undefined &&
        taskkillTimeout > 0 &&
        taskkillTimeout <= 5000,
    );

    const childPid = Number(readFileSync(join(cwd, "child.pid"), "utf8"));
    await new Promise((resolve) => setTimeout(resolve, 100));
    let childAlive = true;
    try {
      process.kill(childPid, 0);
    } catch {
      childAlive = false;
    }
    if (childAlive) {
      try {
        process.kill(childPid, "SIGKILL");
      } catch {
        // The child may exit between the probe and cleanup.
      }
    }
    assert.equal(childAlive, false);
  }
});

void test("stop: GUARD_STOP_CHECK=off still disables it and force still skips only the strain deferral", () =>
  withData(async () => {
    const r = docsRepo();
    r.write("README.md", "# x\n");
    process.env.GUARD_STOP_CHECK = "force";
    try {
      const runner: SyncRunner = (c, a, o) => {
        if (c === "make" && a[0] !== "-n") {
          assert.fail("docs only");
        }
        return c === "make"
          ? ({
              status: a[1] === "check" ? 0 : 2,
            } as unknown as SpawnSyncReturns<string>)
          : (spawnSync(
              c,
              a as string[],
              o as object,
            ) as unknown as SpawnSyncReturns<string>);
      };
      await stopCheck({ cwd: r.dir }, runner, { strain: () => "load 99" });
    } finally {
      delete process.env.GUARD_STOP_CHECK;
    }
  }));

void test("lint: Codex apply_patch (`command`) is read; zsh scripts and temp files are skipped", () => {
  const dir = lintTmp();
  const findings: SyncRunner = () =>
    ({
      status: 1,
      stdout: "SC2086\n",
      stderr: "",
    }) as unknown as SpawnSyncReturns<string>;
  const bash = join(dir, "b.sh");
  const zsh = join(dir, "z.sh");
  writeFileSync(bash, "#!/usr/bin/env bash\necho $x\n");
  writeFileSync(zsh, "#!/bin/zsh\necho $x\n");
  const patch = `*** Begin Patch\n*** Add File: ${bash}\n+y\n*** End Patch\n`;
  assert.match(
    lintFile(
      { tool_name: "apply_patch", tool_input: { command: patch }, cwd: dir },
      findings,
    )?.additionalContext ?? "",
    /b\.sh/,
  );
  assert.equal(
    lintFile({ tool_name: "Write", tool_input: { file_path: zsh } }, findings),
    null,
  );
  const scratch = join(tmp(), "s.sh");
  writeFileSync(scratch, "echo $x\n");
  assert.equal(
    lintFile(
      { tool_name: "Write", tool_input: { file_path: scratch } },
      findings,
    ),
    null,
  );
});
