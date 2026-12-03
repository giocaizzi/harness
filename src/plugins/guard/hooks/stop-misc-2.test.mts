import assert from "node:assert/strict";
import {
  execFileSync,
  spawnSync,
  type SpawnSyncReturns,
} from "node:child_process";
import { createHash } from "node:crypto";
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
import { keepAwake } from "../runtime/services/awake.mjs";
import { resultGate } from "../runtime/handlers/stop/result-gate.mjs";
import { copilotProgress } from "./stop.mjs";
import { stopCheck } from "../runtime/handlers/stop/stop-check.mjs";
import type { CheckerOpts } from "../runtime/handlers/stop/result-gate.mjs";
import type { SyncRunner } from "../runtime/handlers/stop/runner.mjs";
import type { HookInput } from "../runtime/types.mjs";

const tmp = (): string => mkdtempSync(join(tmpdir(), "guard-test-"));
const LINT_ROOT = fileURLToPath(new URL("./.lint-test/", import.meta.url));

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

// A checker module written into its own temp dir, and a registration that names it.
const checkerFile = (body: string): string => {
  const p = join(tmp(), "checker.mjs");
  writeFileSync(p, body);
  return p;
};
const passes = "export const resultErrors = () => []";

const STOP_HOOK = fileURLToPath(new URL("./stop.mjs", import.meta.url));
// The emitted stop hook as a harness runs it: payload on stdin, one JSON object on stdout, exit 0. No GUARD_ variable but
// the ones passed leaks in.
const runStopHook = (
  payload: string,
  extraArgs: string[],
  env: Record<string, string>,
  nodeArgs: string[] = [],
) => {
  const clean = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => !k.startsWith("GUARD_")),
  );
  return spawnSync(process.execPath, [...nodeArgs, STOP_HOOK, ...extraArgs], {
    input: payload,
    encoding: "utf8",
    env: {
      ...clean,
      GUARD_STOP_CHECK: "off",
      GUARD_LIFECYCLE: "off",
      GUARD_OTEL: "off",
      AGENT_RUN_EVENTS_FILE: "",
      CLAUDE_PLUGIN_DATA: tmp(),
      ...env,
    },
  });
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

// Digest mode and result.checker_sha256: the stop gate verifies the checker's bytes and runs those.
const sum = (s: string): string => createHash("sha256").update(s).digest("hex");
const digestEnv = (
  checker: string,
  checkerSum: string,
): Record<string, string> => {
  const p = join(tmp(), "run.json");
  const body = JSON.stringify({
    contract: 3,
    runner: "acme-runner",
    requires: ["result-gate"],
    result: { file: TEMPLATE, checker, checker_sha256: checkerSum },
  });
  writeFileSync(p, body);
  return envFor(p, { AGENT_RUN_MANIFEST_SHA256: sum(body) });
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

void test("awake: a live keeper is reused across session starts; a dead one is replaced", () => {
  const dataDir = tmp();
  let launched = 0;
  const base = {
    dataDir,
    start: 8,
    lookup: () => null,
    platform: "darwin" as NodeJS.Platform,
    launch: () => 1000 + ++launched,
  };
  assert.equal(keepAwake({ ...base, isAlive: () => true })?.keeper, 1001);
  assert.equal(keepAwake({ ...base, isAlive: () => true }), null);
  assert.equal(keepAwake({ ...base, isAlive: () => false })?.keeper, 1002);
  assert.equal(
    keepAwake({ ...base, launch: () => undefined, isAlive: () => false }),
    null,
  );
});

void test("stop: a clean first turn and docs-only change skip make check; a code or mixed change runs it", () =>
  withData(async () => {
    const r = docsRepo();
    await r.stop();
    assert.equal(r.checks.length, 0, "clean tree: skipped");
    r.write("README.md", "# changed\n");
    r.write("docs/guide.md", "new\n");
    r.write("docs/a.png", "x");
    await r.stop();
    assert.equal(r.checks.length, 0, "docs only: skipped");
    r.write("src/a.py", "a = 2\n");
    await r.stop();
    assert.equal(r.checks.length, 1, "mixed: runs");
  }));

void test("stop: GUARD_STOP_CHECK=force runs make check on a clean tree", () =>
  withData(async () => {
    const r = docsRepo();
    process.env.GUARD_STOP_CHECK = "force";
    try {
      await r.stop();
    } finally {
      delete process.env.GUARD_STOP_CHECK;
    }
    assert.equal(r.checks.length, 1);
  }));

void test("stop: a code commit since the last green run is not hidden by a docs-only working tree", () =>
  withData(async () => {
    const r = docsRepo();
    process.env.GUARD_STOP_CHECK = "force";
    try {
      await r.stop();
    } finally {
      delete process.env.GUARD_STOP_CHECK;
    }
    r.write("src/a.py", "a = 3\n");
    r.git("commit", "-qam", "code");
    r.write("README.md", "# after\n");
    await r.stop();
    assert.equal(
      r.checks.length,
      2,
      "the diff is taken against the green run, not HEAD",
    );
    r.write("README.md", "# docs commit\n");
    r.git("commit", "-qam", "docs");
    await r.stop();
    assert.equal(
      r.checks.length,
      2,
      "only a docs commit since the last green run: skipped",
    );
  }));

void test("stop: a code file renamed into docs/ still runs the check (renames count as delete and add)", () =>
  withData(async () => {
    const r = docsRepo();
    r.git("mv", "src/a.py", "docs/a.py");
    await r.stop();
    assert.equal(r.checks.length, 1);
  }));

void test("stop: the repo's .stop-check-ignore keeps matching docs checked and extends the skip list", () =>
  withData(async () => {
    const r = docsRepo();
    r.write(".stop-check-ignore", "!docs/**\nsite/**\n");
    r.git("add", ".stop-check-ignore");
    r.git("commit", "-qm", "rules");
    r.write("site/index.html", "<p>");
    await r.stop();
    assert.equal(r.checks.length, 0, "extended skip list");
    r.write("docs/guide.md", "x\n");
    await r.stop();
    assert.equal(r.checks.length, 1, "`!docs/**`: runs");
  }));

void test('stop check: Antigravity hook receives { decision: "continue", reason } when blocked or passes cleanly', () => {
  const res = spawnSync(
    process.execPath,
    [join(import.meta.dirname, "stop.mjs"), "--harness=antigravity"],
    {
      input: JSON.stringify({
        conversationId: "agy-stop-1",
        workspacePaths: ["/tmp/nonexistent"],
        terminationReason: "NO_TOOL_CALL",
      }),
      encoding: "utf8",
    },
  );
  assert.equal(res.status, 0);
  assert.equal(res.stdout, "");
});

void test("stop check: Antigravity usage reaches a recovered transcript without an explicit path", () => {
  const home = tmp();
  const data = tmp();
  const conversationId = "agy-recovered-1";
  const logs = join(
    home,
    ".gemini",
    "antigravity-cli",
    "brain",
    conversationId,
    ".system_generated",
    "logs",
  );
  mkdirSync(logs, { recursive: true });
  writeFileSync(
    join(logs, "transcript.jsonl"),
    `${JSON.stringify({
      step_index: 4,
      type: "PLANNER_RESPONSE",
      input_tokens: 10,
      output_tokens: 2,
      cache_read_tokens: 0,
    })}\n`,
  );

  const res = spawnSync(
    process.execPath,
    [join(import.meta.dirname, "stop.mjs"), "--harness=antigravity"],
    {
      input: JSON.stringify({
        conversationId,
        terminationReason: "NO_TOOL_CALL",
      }),
      encoding: "utf8",
      env: {
        ...process.env,
        CLAUDE_PLUGIN_DATA: data,
        GUARD_OTEL: "off",
        GUARD_STOP_CHECK: "off",
        HOME: home,
      },
    },
  );
  assert.equal(res.status, 0, res.stderr);
  assert.equal(res.stdout, "");
  assert.match(
    readFileSync(join(data, "sessions", `${conversationId}.jsonl`), "utf8"),
    /"lastTranscriptStep":4/,
  );
});

void test("result check: the stop hook CLI keeps a stop blocked on a payload that is not an object when a run is identified", () => {
  for (const payload of ["null", "5", "[]", '"x"']) {
    const blocked = runStopHook(payload, [], { AGENT_RUN_ID: "run-1" });
    assert.equal(blocked.status, 0, blocked.stderr);
    const out = JSON.parse(blocked.stdout) as { decision: string };
    assert.equal(out.decision, "block");
    assert.equal(runStopHook(payload, [], {}).stdout, "");
  }
});

void test("result gate: a checker whose bytes match checker_sha256 runs, in ownership and digest mode", async () => {
  try {
    const body = "export const resultErrors = () => ['custom']";
    const c = checkerFile(body);
    const owner = envFor(
      manifest({ file: TEMPLATE, checker: c, checker_sha256: sum(body) }),
    );
    for (const env of [owner, digestEnv(c, sum(body))]) {
      const out = await gate({ cwd: gateRepo(validResult()) }, env);
      assert.match(
        out ?? "",
        /block 1; the registration names a result checker[\s\S]*\ncustom\n/,
      );
    }
  } finally {
    delete process.env.CLAUDE_PLUGIN_DATA;
  }
});

void test("result gate: a checker that does not match checker_sha256 blocks the stop with the reason", async () => {
  try {
    const c = checkerFile(passes);
    const owner = envFor(
      manifest({ file: TEMPLATE, checker: c, checker_sha256: "0".repeat(64) }),
    );
    const out = await gate({ cwd: gateRepo(validResult()) }, owner);
    assert.match(
      out ?? "",
      /^Run registration failed: result\.checker .*sha256 does not match result\.checker_sha256/,
    );
    // a checker swapped after the manifest was written: caught by the hash
    const body = "export const resultErrors = () => []";
    const swapped = checkerFile(body);
    const env = digestEnv(swapped, sum(body));
    writeFileSync(swapped, "export const resultErrors = () => ['evil']");
    const out2 = await gate({ cwd: gateRepo(validResult()) }, env);
    assert.match(out2 ?? "", /sha256 does not match result\.checker_sha256/);
  } finally {
    delete process.env.CLAUDE_PLUGIN_DATA;
  }
});

void test("result gate: a digest-trusted manifest whose checker has no checker_sha256 blocks the stop", async () => {
  try {
    const p = join(tmp(), "run.json");
    const body = JSON.stringify({
      contract: 3,
      runner: "acme-runner",
      requires: ["result-gate"],
      result: { file: TEMPLATE, checker: checkerFile(passes) },
    });
    writeFileSync(p, body);
    const out = await gate(
      { cwd: gateRepo(validResult()) },
      envFor(p, { AGENT_RUN_MANIFEST_SHA256: sum(body) }),
    );
    assert.match(
      out ?? "",
      /^Run registration failed: result\.checker needs result\.checker_sha256/,
    );
  } finally {
    delete process.env.CLAUDE_PLUGIN_DATA;
  }
});

// Copilot CLI's reading of hook stdout (hooks reference, "Progress messages"): each line that is one JSON object with
// type "progress" is shown and removed; the rest, joined and trimmed, is parsed as the answer.
const copilotReads = (stdout: string) => {
  const progress: unknown[] = [];
  const rest = stdout.split("\n").filter((line) => {
    try {
      const v: unknown = JSON.parse(line.trim());
      if (
        typeof v === "object" &&
        v !== null &&
        "type" in v &&
        v.type === "progress"
      ) {
        progress.push("message" in v ? v.message : undefined);
        return false;
      }
    } catch {
      // not a progress line
    }
    return true;
  });
  return { progress, answer: JSON.parse(rest.join("\n").trim()) as unknown };
};

void test("Copilot stop: a warn-only systemMessage also goes out as a progress line, and the answer still parses (#418, #416)", () => {
  const warn = {
    systemMessage: "2 commits not pushed\nno draft PR for feat/x",
  };
  const seen = copilotReads(copilotProgress(warn) + JSON.stringify(warn));
  assert.deepEqual(seen.progress, [warn.systemMessage]);
  assert.deepEqual(seen.answer, warn);
  const block = { decision: "block" as const, reason: "make check failed" };
  assert.equal(copilotProgress(block), "");
  assert.deepEqual(copilotReads(JSON.stringify(block)).answer, block);
});
