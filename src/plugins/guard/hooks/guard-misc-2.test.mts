import assert from "node:assert/strict";
import { type SpawnSyncReturns, spawnSync } from "node:child_process";
import {
  mkdtempSync,
  writeFileSync,
  openSync,
  closeSync,
  mkdirSync,
  realpathSync,
  symlinkSync,
  readFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import type { HostFacts } from "../core/types.mjs";
import { handle } from "../runtime/handlers/handle.mjs";
import { pythonManager } from "../runtime/services/host-facts.mjs";
import type { ExtendedHookInput } from "../runtime/handlers/handle.mjs";
import type { GuardDeps, HandleResult } from "../runtime/handlers/respond.mjs";
import type {
  HandleDeps,
  HookSpecificOutput,
  HookOutputPayload,
} from "../runtime/types.mjs";

const calm = async (): Promise<HostFacts> => {
  await Promise.resolve();
  return { load1: 1, freeGb: 100 };
};

const setup = (
  deps: Partial<GuardDeps> = {},
): ((input: ExtendedHookInput) => Promise<HandleResult>) => {
  const dataDir = mkdtempSync(join(tmpdir(), "guard-test-"));
  return (input) =>
    handle(
      { session_id: "s1", cwd: "/", ...input },
      {
        dataDir,
        env: {},
        hostFacts: calm,
        run: async () => {
          await Promise.resolve();
          return null;
        },
        pythonManager,
        ...deps,
      },
    );
};

const pre = (tool_name: string, command: string): ExtendedHookInput => ({
  hook_event_name: "PreToolUse",
  tool_name,
  tool_input: { command },
});

// A run registration for the in-process tests: a manifest in a temp dir, trusted through `runVet` (the real vet needs
// a file out of the test user's reach). `requires` follows the keys the registration sets.
const RO = {
  writable: () => false,
  owner: () => false,
  readOnlyMount: () => false,
};
const REG_DIR = mkdtempSync(join(tmpdir(), "guard-run-reg-"));
let regCount = 0;
const DEFAULT_REG: Record<string, unknown> = {
  labels: { approval: "agent-ok", takeover: "factory-takeover" },
  protected_paths: {
    globs: [".factory/**"],
    exempt: [".factory/runs/*/*/**"],
  },
};
const writeManifest = (reg: Record<string, unknown>): string => {
  const requires = [
    ...(reg.labels ? ["labels"] : []),
    ...(reg.protected_paths ? ["protected-paths"] : []),
    ...(reg.modes ? ["modes"] : []),
    ...(Array.isArray(reg.requires) ? (reg.requires as string[]) : []),
  ];
  const file = join(REG_DIR, `m${String(regCount++)}.json`);
  writeFileSync(
    file,
    JSON.stringify({
      contract: 3,
      runner: "acme-runner",
      ...reg,
      requires: [...new Set(requires)].sort(),
    }),
  );
  return file;
};
// A registered unattended run (override AGENT_RUN_MODE for an attended one): `reg` is the registration, `env` adds to
// the run's variables, `deps` to the hook's.
const registered = (
  reg: Record<string, unknown> = DEFAULT_REG,
  env: Record<string, string | undefined> = {},
  deps: Partial<HandleDeps> = {},
): ((input: ExtendedHookInput) => Promise<HandleResult>) =>
  setup({
    env: {
      AGENT_RUN_ID: "r1",
      AGENT_RUN_TICKET: "acme/app#7",
      AGENT_RUN_MANIFEST: writeManifest(reg),
      ...env,
    },
    runVet: RO,
    ...deps,
  });

// Runs the hook as a child with `payload` as a file on its stdin: a file reads to EOF at once, so a test of a rule does
// not depend on pipe timing (a closed pipe on a hook that exits early raises EPIPE). The hook's reader waits for the
// whole payload on a pipe too: stdin.test.mts covers that.
const hookSync = (
  script: string,
  args: string[],
  payload: string,
  opts: { env: NodeJS.ProcessEnv; timeout?: number },
): SpawnSyncReturns<string> => {
  const file = join(mkdtempSync(join(tmpdir(), "guard-in-")), "in.json");
  writeFileSync(file, payload);
  const fd = openSync(file, "r");
  try {
    return spawnSync(process.execPath, [script, ...args], {
      stdio: [fd, "pipe", "pipe"],
      encoding: "utf8",
      ...opts,
    });
  } finally {
    closeSync(fd);
  }
};

const decision = (out: HandleResult): HookSpecificOutput | undefined => {
  if (!out.stdout) return undefined;
  const parsed = JSON.parse(out.stdout) as HookOutputPayload;
  return parsed.hookSpecificOutput;
};

interface EventFileLine {
  cmd_hash?: string;
  decision?: string;
  rule?: string;
  span_id?: string;
  trace_id?: string;
  ts?: string;
}

// An edit tool's call, from `cwd`.
const edit = (file_path: string, cwd: string): ExtendedHookInput => ({
  hook_event_name: "PreToolUse",
  tool_name: "Write",
  tool_input: { file_path },
  cwd,
});
const denied = (out: HandleResult): boolean =>
  decision(out)?.permissionDecision === "deny";

// ---- Branch lifecycle wiring: the session-start sweep, the sweep notice and the queued agent notes

const lifecycleSetup = (
  lifecycle: NonNullable<GuardDeps["lifecycle"]>,
  deps: Partial<GuardDeps> = {},
  events: [string, Record<string, unknown>][] = [],
) =>
  setup({
    pluginRoot: mkdtempSync(join(tmpdir(), "guard-root-")),
    env: { GUARD_LIFECYCLE: "on", GUARD_PUSH_SCAN: "off" },
    lifecycle,
    emit: (e, a) => {
      events.push([e, a]);
    },
    ...deps,
  });
const start = (cwd = "/r"): ExtendedHookInput => ({
  hook_event_name: "SessionStart",
  source: "startup",
  cwd,
});

// ---- Push scan and pr-batch at the hook

const scanRun =
  (leaks: object[], calls: string[] = []) =>
  async (argv: readonly string[]): Promise<string | null> => {
    await Promise.resolve();
    calls.push(argv.join(" "));
    if (argv[0] === "gitleaks") return JSON.stringify(leaks);
    if (argv.includes("@{u}")) return "origin/feat/x\n";
    if (argv.includes("rev-list")) return "1\n";
    return null;
  };

void test("a decision does not wait for telemetry", async () => {
  const h = setup({
    emit: () =>
      new Promise<void>(() => {
        /* noop */
      }),
  });
  assert.equal(
    decision(await h(pre("Bash", "rm -rf build")))?.permissionDecision,
    "ask",
  );
});

void test("a skill loaded by its namespaced and its bare name is one guard.skill", async () => {
  const events: [string, Record<string, unknown>][] = [];
  const h = setup({
    emit: (event, attrs) => {
      events.push([event, attrs]);
    },
    knownSkills: new Set(["ship"]),
  });
  await h({
    hook_event_name: "PreToolUse",
    tool_name: "Skill",
    tool_input: { skill: "dev-tools:ship" },
  });
  await h({ hook_event_name: "UserPromptSubmit", prompt: "/ship" });
  assert.deepEqual(
    events.filter(([e]) => e === "guard.skill").map(([, a]) => a.skill),
    ["ship"],
  );
});

void test("a registered run: an edit through a dangling symlink is checked at its target", async () => {
  const repo = realpathSync(mkdtempSync(join(tmpdir(), "guard-links-")));
  mkdirSync(join(repo, ".git"));
  symlinkSync(".github/workflows/new.yml", join(repo, "notes.md"));
  symlinkSync("b", join(repo, "a"));
  symlinkSync("a", join(repo, "b"));
  symlinkSync(".github/workflows", join(repo, "wf"));
  const run = registered();
  assert.ok(
    denied(await run(edit(join(repo, "notes.md"), repo))),
    "the final component",
  );
  assert.ok(
    denied(await run(edit(join(repo, "wf", "new.yml"), repo))),
    "a middle component",
  );
  assert.ok(
    denied(await run(edit(join(repo, "a"), repo))),
    "a link loop is protected",
  );
  assert.ok(!denied(await run(edit(join(repo, "plain.md"), repo))));
});

void test("a registered run: a link target is followed component by component, before its `..` applies", async () => {
  const repo = realpathSync(mkdtempSync(join(tmpdir(), "guard-dotdot-")));
  mkdirSync(join(repo, ".git"));
  mkdirSync(join(repo, ".github", "workflows"), { recursive: true });
  symlinkSync(".github/workflows", join(repo, "d"));
  symlinkSync("d/../ci.yml", join(repo, "n.md"));
  mkdirSync(join(repo, "src"));
  symlinkSync("../src/../src/ok.md", join(repo, "src", "fine.md"));
  const run = registered();
  assert.ok(
    denied(await run(edit(join(repo, "n.md"), repo))),
    "d/../ci.yml is .github/ci.yml",
  );
  assert.ok(!denied(await run(edit(join(repo, "src", "fine.md"), repo))));
});

void test("a registered run: a `..` in the edit tool's own path applies after the link before it, as the kernel does", async () => {
  const repo = realpathSync(mkdtempSync(join(tmpdir(), "guard-rawdots-")));
  mkdirSync(join(repo, ".git"));
  mkdirSync(join(repo, ".github", "workflows"), { recursive: true });
  symlinkSync(".github/workflows", join(repo, "d"));
  mkdirSync(join(repo, "src", "a"), { recursive: true });
  symlinkSync("src/a", join(repo, "ok"));
  const run = registered();
  // `d/../ci.yml` is `.github/ci.yml`: absolute, relative to the cwd, and with a `./` in front
  assert.ok(denied(await run(edit(`${repo}/d/../ci.yml`, repo))));
  assert.ok(denied(await run(edit("d/../ci.yml", repo))));
  assert.ok(denied(await run(edit("./d/../ci.yml", repo))));
  // a link that leads somewhere harmless stays allowed
  assert.ok(!denied(await run(edit(`${repo}/ok/../x.md`, repo))));
  assert.ok(!denied(await run(edit(join(repo, "src", "x.md"), repo))));
});

void test("a registered run: a run variable changed mid-session denies every tool call", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "guard-pin-"));
  const manifest = writeManifest(DEFAULT_REG);
  const call = (extra: Record<string, string>) =>
    setup({
      dataDir,
      runVet: RO,
      env: {
        AGENT_RUN_ID: "r1",
        AGENT_RUN_TICKET: "acme/app#7",
        AGENT_RUN_MANIFEST: manifest,
        ...extra,
      },
    })({ ...pre("Bash", "echo a > .github/ci.yml"), cwd: "/" });
  assert.ok(denied(await call({})), "the first call pins the run");
  const attended = decision(await call({ AGENT_RUN_MODE: "attended" }));
  assert.equal(attended?.permissionDecision, "deny");
  assert.match(
    attended.permissionDecisionReason ?? "",
    /run variables changed during the session \(AGENT_RUN_MODE\)/,
  );
  assert.doesNotMatch(attended.permissionDecisionReason ?? "", /attended/);
  assert.match(
    decision(await call({ AGENT_RUN_TICKET: "acme/app#8" }))
      ?.permissionDecisionReason ?? "",
    /changed during the session \(AGENT_RUN_TICKET\)/,
  );
});

void test("a registered run: the protected-path check denies within the hook budget on worst cases (#213 review)", async () => {
  const testRepo = mkdtempSync(join(tmpdir(), "guard-protect-"));
  mkdirSync(join(testRepo, ".git"));
  // Past the cap the globs are short.
  const globs = (n: number): string =>
    Array.from({ length: n }, (_, i) =>
      n > 256
        ? `p${String(i)}/**`
        : i % 3 === 0
          ? `**/${"d".repeat(30)}${String(i)}/**/*.yml`
          : i % 3 === 1
            ? `p${String(i)}/**/**/q/**`
            : `[a-c]*${String(i)}?/x*/**`,
    ).join("\n");
  const deep = "a/".repeat(300) + "b";
  const cases: readonly [number, string][] = [
    [254, "sed -i s/a/b/ " + Array(3000).fill(deep).join(" ")],
    [
      254,
      "mv " +
        Array.from({ length: 3000 }, (_, i) => `$V${String(i)}/${deep}`).join(
          " ",
        ) +
        " dist/",
    ],
    [
      254,
      "cp " +
        Array.from({ length: 3000 }, (_, i) => `s${String(i)}/${deep}`).join(
          " ",
        ) +
        " dist/",
    ],
    [
      254,
      "rm " +
        Array.from(
          { length: 500 },
          (_, i) => `x${String(i)}/${"*/".repeat(40)}y`,
        ).join(" "),
    ],
    [254, "echo x > " + "*a".repeat(50000)],
    [254, Array(500).fill("cd src && echo x > a/b/c").join("; ")],
    [254, "echo " + "{a,b}".repeat(4000)],
    [254, "rm " + "{a,b}".repeat(4000)],
    [5000, "echo x > a"],
  ];
  for (const [n, plain] of cases) {
    // Each case ends in a protected write, so the only right answer is a deny, whatever limit it hits first.
    const command = `${plain}; echo x > .github/workflows/ci.yml`;
    const started = Date.now();
    const out = await registered(DEFAULT_REG, {
      AGENT_RUN_PROTECTED_PATHS: globs(n),
      AGENT_RUN_EVENTS_FILE: "",
    })({ ...pre("Bash", command), cwd: testRepo });
    assert.ok(
      Date.now() - started < 10000,
      `${String(Date.now() - started)} ms: ${command.slice(0, 40)}`,
    );
    assert.equal(
      decision(out)?.permissionDecision,
      "deny",
      `no deny: ${command.slice(0, 40)}`,
    );
  }
});

void test("through the real hook, a risky command behind a wrapper option asks; the safe one passes (#282)", () => {
  const script = fileURLToPath(new URL("./guard.mjs", import.meta.url));
  const run = (command: string): string => {
    const r = hookSync(
      script,
      ["PreToolUse"],
      JSON.stringify({
        hook_event_name: "PreToolUse",
        tool_name: "Bash",
        tool_input: { command },
        cwd: "/",
        session_id: "s",
      }),
      {
        timeout: 20000,
        env: {
          ...process.env,
          GUARD_OTEL: "off",
          GUARD_UNATTENDED: "",
          AGENT_RUN_ID: "",
          AGENT_RUN_EVENTS_FILE: "",
          CLAUDE_PLUGIN_DATA: mkdtempSync(join(tmpdir(), "guard-test-")),
        },
      },
    );
    assert.equal(r.status, 0, r.stderr);
    return r.stdout
      ? ((JSON.parse(r.stdout) as HookOutputPayload).hookSpecificOutput
          ?.permissionDecision ?? "allow")
      : "allow";
  };
  for (const c of [
    "sudo -E bash -c 'rm -rf /x'",
    "caffeinate -i bash -c 'rm -rf /x'",
    "time -p bash -c 'git reset --hard'",
    "timeout -s KILL 5 bash -c 'rm -rf /x'",
    "env -S 'rm -rf /x'",
    "watch 'rm -rf /x'",
    "stdbuf -oL bash -c 'rm -rf /x'",
    "taskset 1 bash -c 'rm -rf /x'",
    "sudo --frobnicate ls",
  ]) {
    assert.equal(run(c), "ask", c);
  }
  for (const c of [
    "sudo -E git status",
    "watch -n 2 git status",
    "time -p git status",
  ]) {
    assert.equal(run(c), "allow", c);
  }
});

void test("time before a reserved word and chrt without a priority hide no command (#282 review)", async () => {
  const testRepo = mkdtempSync(join(tmpdir(), "guard-time-"));
  mkdirSync(join(testRepo, ".git"));
  const run = async (command: string, inRun: boolean): Promise<string> => {
    const h = inRun
      ? registered(DEFAULT_REG, { AGENT_RUN_PROTECTED_PATHS: "" })
      : setup({ env: {} });
    const out = await h({ ...pre("Bash", command), cwd: testRepo });
    return decision(out)?.permissionDecision ?? "allow";
  };
  const label = "GH api repos/o/r/issues/1/labels --input b.json";
  // In a registered run: the protected-path check and the label check see the command inside the group or after `!`.
  for (const c of [
    "time { tee .github/workflows/ci.yml < b; }",
    "time ! tee .github/workflows/ci.yml < b",
    "time { rm -rf .factory/runs/12; }",
    `time { ${label}; }`,
    `time { sudo -E ${label}; }`,
    `time ! ${label}`,
    `time -p { ${label}; }`,
    `time -p ${label}`,
    `chrt --idle ${label}`,
  ]) {
    assert.equal(await run(c, true), "deny", c);
  }
  assert.equal(await run("time make", true), "allow");
  // Outside a run: a recursive delete still asks, a write to .github is not protected.
  for (const c of [
    "time { rm -rf .factory/runs/12; }",
    "time ! rm -rf src",
    "time -p bash -c 'rm -rf x'",
    "chrt -i bash -c 'rm -rf x'",
    "chrt --other bash -c 'rm -rf x'",
    "chrt -f 10 bash -c 'rm -rf x'",
  ]) {
    assert.equal(await run(c, false), "ask", c);
  }
  for (const c of [
    "time { tee .github/workflows/ci.yml < b; }",
    "time make",
    "chrt -b make",
  ]) {
    assert.equal(await run(c, false), "allow", c);
  }
});

void test("a long chain of commands is judged in linear time, and the decision is the same as for a short one", () => {
  const script = fileURLToPath(new URL("./guard.mjs", import.meta.url));
  const run = (command: string): { ms: number; out: string } => {
    const started = Date.now();
    const r = hookSync(
      script,
      ["PreToolUse"],
      JSON.stringify({
        hook_event_name: "PreToolUse",
        tool_name: "Bash",
        tool_input: { command },
        cwd: "/",
        session_id: "s",
      }),
      {
        timeout: 20000,
        env: {
          ...process.env,
          GUARD_OTEL: "off",
          AGENT_RUN_EVENTS_FILE: "",
          CLAUDE_PLUGIN_DATA: mkdtempSync(join(tmpdir(), "guard-test-")),
        },
      },
    );
    assert.equal(
      r.error,
      undefined,
      "spawn failed: " + (r.error?.message ?? ""),
    );
    assert.equal(r.status, 0, r.stderr);
    return { out: r.stdout, ms: Date.now() - started };
  };
  const chain = (n: number): string => "echo x;".repeat(n);
  assert.equal(run(chain(50)).out, "");
  assert.match(run(`${chain(50)} rm -rf /`).out, /"permissionDecision":"deny"/);
  // Quadratic, 20,000 segments took ~49 s; linear takes ~0.8 s locally. 8 s leaves ~10x for a slow CI runner.
  const big = run(chain(20000));
  assert.equal(big.out, "");
  assert.ok(big.ms < 8000, `${String(big.ms)} ms for 20,000 segments`);
  assert.match(
    run(`${chain(20000)} rm -rf /`).out,
    /"permissionDecision":"deny"/,
  );
});

void test("a registered run: a protected edit and a protected shell write are counted in the events file", async () => {
  const repo = mkdtempSync(join(tmpdir(), "guard-repo-"));
  mkdirSync(join(repo, ".git"));
  const events = join(
    mkdtempSync(join(tmpdir(), "guard-events-")),
    "events.jsonl",
  );
  const inRun = registered(DEFAULT_REG, { AGENT_RUN_EVENTS_FILE: events });
  await inRun({
    hook_event_name: "PreToolUse",
    tool_name: "Write",
    tool_input: { file_path: join(repo, ".github", "x.yml"), content: "x" },
    cwd: repo,
  });
  await inRun({
    ...pre("Bash", "gh issue edit 1 --add-label agent-ok"),
    cwd: repo,
  });
  await inRun({ ...pre("Bash", "echo x > .github/x"), cwd: repo });
  const lines = readFileSync(events, "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l) as EventFileLine);
  assert.deepEqual(
    lines.map((l) => [l.decision, l.rule]),
    [
      ["deny", "protected-path"],
      ["deny", "run-label"],
      ["deny", "protected-path"],
    ],
  );
  assert.equal(lines[0]?.cmd_hash, undefined, "an edit has no command");
  assert.match(lines[1]?.cmd_hash ?? "", /^[0-9a-f]{12}$/);
});

void test("a session with only FACTORY_* variables is an ordinary unregistered session: no deny", async () => {
  const h = setup({
    env: { FACTORY_RUN_ID: "r1", FACTORY_EVENTS_FILE: "/x/events.jsonl" },
  });
  assert.equal(decision(await h(pre("Bash", "ls"))), undefined);
  assert.equal(
    decision(
      await h({
        hook_event_name: "PreToolUse",
        tool_name: "Edit",
        tool_input: { file_path: "/x/a.ts" },
      }),
    ),
    undefined,
  );
});

// A contract-2 runner (GUARD_RUN_*) meeting guard 2.0.0 after a plugin update: guard reads none of its variables for
// a decision, so without this check the run would be an ordinary unregistered session (no label, protected-path or
// result-gate rule). It fails closed instead (rule run-registration).
void test("a session that sets the contract-2 GUARD_RUN_* variables denies its tool calls", async () => {
  const file = join(REG_DIR, "contract-2.json");
  writeFileSync(
    file,
    JSON.stringify({
      contract: 2,
      runner: "acme-runner",
      requires: ["labels"],
      labels: { approval: "agent-ok" },
    }),
  );
  const h = setup({
    env: { GUARD_RUN_ID: "r1", GUARD_RUN_MANIFEST: file },
    runVet: RO,
  });
  assert.equal(
    decision(await h(pre("Bash", "ls")))?.permissionDecision,
    "deny",
  );
});

void test("a registered unattended run: a crash in the shell check denies every command, an attended one only the risky", async () => {
  const boom = async (): Promise<HostFacts> => {
    await Promise.resolve();
    throw new Error("boom");
  };
  const build = pre("Bash", "npm run build");
  assert.equal(
    decision(await registered(DEFAULT_REG, {}, { hostFacts: boom })(build))
      ?.permissionDecision,
    "deny",
  );
  assert.equal(
    decision(
      await registered(
        DEFAULT_REG,
        { AGENT_RUN_MODE: "attended" },
        { hostFacts: boom },
      )(build),
    ),
    undefined,
  );
  assert.equal(
    decision(await setup({ hostFacts: boom })(build)),
    undefined,
    "no run",
  );
});

void test("SessionStart: guard.session says whether a run is registered and which runner, never a path", async () => {
  const attrsOf = async (
    env: Record<string, string | undefined>,
  ): Promise<Record<string, unknown>> => {
    const sent: Record<string, unknown>[] = [];
    const h = setup({
      env,
      runVet: RO,
      emit: (e, a) => {
        if (e === "guard.session") sent.push(a);
      },
    });
    await h({ hook_event_name: "SessionStart", source: "startup" });
    assert.equal(sent.length, 1);
    return sent[0] ?? {};
  };
  assert.equal((await attrsOf({}))["run.registered"], false);
  const file = writeManifest(DEFAULT_REG);
  const reg = await attrsOf({
    AGENT_RUN_ID: "r1",
    AGENT_RUN_TICKET: "acme/app#7",
    AGENT_RUN_MANIFEST: file,
  });
  assert.equal(reg["run.registered"], true);
  assert.equal(reg["runner.name"], "acme-runner");
  assert.equal(reg["runner.contract"], 3);
  assert.match(String(reg["runner.manifest_sha16"]), /^[0-9a-f]{16}$/);
  assert.doesNotMatch(
    JSON.stringify(reg),
    new RegExp(file.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&")),
  );
  assert.equal(
    (
      await attrsOf({
        AGENT_RUN_ID: "r1",
        AGENT_RUN_MANIFEST: join(REG_DIR, "missing.json"),
      })
    )["run.registered"],
    false,
    "a failed registration is not registered",
  );
});

void test("through the real hook: a run id without a manifest denies; the contract probe says enforced", () => {
  const script = fileURLToPath(new URL("./guard.mjs", import.meta.url));
  // An empty manifest variable is itself a registration failure, so the child gets none.
  const inherited: NodeJS.ProcessEnv = { ...process.env };
  delete inherited.AGENT_RUN_MANIFEST;
  const run = (env: Record<string, string>, args = ["PreToolUse"]) =>
    hookSync(
      script,
      args,
      JSON.stringify({
        hook_event_name: "PreToolUse",
        tool_name: "Read",
        tool_input: { file_path: "/x/a.ts" },
        cwd: tmpdir(),
        session_id: "s",
      }),
      {
        timeout: 20000,
        env: {
          ...inherited,
          GUARD_OTEL: "off",
          GUARD_UNATTENDED: "",
          AGENT_RUN_ID: "",
          AGENT_RUN_EVENTS_FILE: "",
          CLAUDE_PLUGIN_DATA: mkdtempSync(join(tmpdir(), "guard-test-")),
          ...env,
        },
      },
    );
  const noManifest = run({ AGENT_RUN_ID: "r1" });
  assert.equal(noManifest.status, 0, noManifest.stderr);
  assert.match(noManifest.stdout, /"permissionDecision":"deny"/);
  assert.match(noManifest.stdout, /AGENT_RUN_MANIFEST is not/);
  const plain = run({});
  assert.equal(plain.stdout, "");
  const probe = spawnSync(process.execPath, [script, "--contract"], {
    encoding: "utf8",
    input: "",
    timeout: 10000,
    env: { ...process.env, GUARD_OTEL: "off" },
  });
  assert.equal(probe.status, 0);
  assert.match(probe.stdout, /"enforced":true/);
});

void test("SessionStart: the repo sweep starts once per session; GUARD_LIFECYCLE=off and a missing plugin root skip it; a throw is swallowed", async () => {
  const spawned: { cwd: string; registered: boolean }[] = [];
  const lifecycle = {
    startSessionSweep: (o: { cwd: string; registered: boolean }) => {
      spawned.push({ cwd: o.cwd, registered: o.registered });
    },
  };
  const h = lifecycleSetup(lifecycle);
  await h(start());
  await h(start());
  assert.deepEqual(spawned, [{ cwd: "/r", registered: false }]);

  spawned.length = 0;
  await lifecycleSetup(lifecycle, {
    env: { GUARD_LIFECYCLE: "off" },
  })(start());
  await lifecycleSetup(lifecycle, { pluginRoot: "" })(start());
  assert.deepEqual(spawned, []);

  const file = writeManifest(DEFAULT_REG);
  await lifecycleSetup(lifecycle, {
    runVet: RO,
    env: {
      GUARD_LIFECYCLE: "on",
      AGENT_RUN_ID: "r1",
      AGENT_RUN_TICKET: "acme/app#7",
      AGENT_RUN_MANIFEST: file,
    },
  })(start());
  assert.deepEqual(spawned, [{ cwd: "/r", registered: true }]);

  const out = await lifecycleSetup({
    startSessionSweep: () => {
      throw new Error("spawn failed");
    },
  })(start());
  assert.deepEqual(out, {});
});

void test("the sweep notice and queued agent notes reach the first tool call without a decision, each once, and are logged", async () => {
  const queued = ["`feat/x` has 2 commits origin does not have: push them."];
  const events: [string, Record<string, unknown>][] = [];
  const h = lifecycleSetup(
    {
      sweepNotice: () => "sweep: removed 12 local branches",
      takeAgentNotes: () => queued.splice(0),
    },
    {},
    events,
  );
  // a call that gets a decision delivers nothing and spends nothing
  const asked = await h(pre("Bash", "git reset --hard"));
  assert.equal(decision(asked)?.permissionDecision, "ask");
  assert.doesNotMatch(asked.stdout ?? "", /sweep:/);
  const first = await h(pre("Bash", "ls"));
  const ctx = decision(first)?.additionalContext ?? "";
  assert.match(ctx, /sweep: removed 12 local branches/);
  assert.match(
    ctx,
    /ention it once; do not sweep further unless the user asks/,
  );
  assert.match(ctx, /`feat\/x` has 2 commits origin does not have/);
  assert.equal(
    (JSON.parse(first.stdout ?? "{}") as HookOutputPayload).systemMessage,
    "sweep: removed 12 local branches",
    "the user sees the sweep summary",
  );
  assert.equal(decision(await h(pre("Bash", "ls"))), undefined);
  assert.deepEqual(
    events
      .filter(([e]) => e === "guard.reminder")
      .map(([, a]) => a.rule)
      .sort(),
    ["branch-lifecycle", "repo-sweep"],
  );
  // a note queued later is delivered on the next call
  queued.push("later note");
  assert.match(
    decision(await h(pre("Bash", "ls")))?.additionalContext ?? "",
    /later note/,
  );
});

void test("GUARD_LIFECYCLE=off delivers neither the sweep notice nor queued notes; no notice means no message", async () => {
  const seen: string[] = [];
  const fakes = {
    sweepNotice: () => {
      seen.push("notice");
      return "sweep: x";
    },
    takeAgentNotes: () => {
      seen.push("notes");
      return ["note"];
    },
  };
  const off = lifecycleSetup(fakes, { env: { GUARD_LIFECYCLE: "off" } });
  assert.equal(decision(await off(pre("Bash", "ls"))), undefined);
  assert.deepEqual(seen, []);
  const quiet = lifecycleSetup({
    sweepNotice: () => null,
    takeAgentNotes: () => [],
  });
  assert.equal(decision(await quiet(pre("Bash", "ls"))), undefined);
});

void test("push scan at the hook: a finding denies, a scan that cannot finish asks, GUARD_PUSH_SCAN=off skips it", async () => {
  const leak = {
    RuleID: "aws-access-token",
    File: "app.env",
    StartLine: 3,
    Commit: "1234567890abcdef",
    Secret: "AKIAIOSFODNN7EXAMPLE",
  };
  const events: [string, Record<string, unknown>][] = [];
  const denied = await setup({
    env: { GUARD_PUSH_SCAN: "on" },
    run: scanRun([leak]),
    emit: (e, a) => {
      events.push([e, a]);
    },
  })(pre("Bash", "git push"));
  const d = decision(denied);
  assert.equal(d?.permissionDecision, "deny");
  assert.match(d.permissionDecisionReason ?? "", /1234567 app\.env:3/);
  assert.doesNotMatch(denied.stdout ?? "", /AKIA/);
  const record = events.find(([e]) => e === "guard.decision")?.[1];
  assert.equal(record?.rule, "push-scan");
  assert.equal(record.findings, 1);
  assert.doesNotMatch(JSON.stringify(events), /app\.env|AKIA/);

  const clean = await setup({
    env: { GUARD_PUSH_SCAN: "on" },
    run: scanRun([]),
  })(pre("Bash", "git push"));
  assert.equal(decision(clean), undefined);

  const slow = await setup({
    env: { GUARD_PUSH_SCAN: "on" },
    factsMs: 30,
    run: async () => {
      await new Promise((r) => setTimeout(r, 200));
      return null;
    },
  })(pre("Bash", "git push"));
  assert.equal(decision(slow)?.permissionDecision, "ask");
  assert.match(
    decision(slow)?.permissionDecisionReason ?? "",
    /Secret scan could not run/,
  );

  const calls: string[] = [];
  const off = await setup({
    env: { GUARD_PUSH_SCAN: "off" },
    run: scanRun([leak], calls),
  })(pre("Bash", "git push"));
  assert.equal(decision(off), undefined);
  assert.ok(!calls.some((c) => c.startsWith("gitleaks")));
});

void test("push scan at the hook: 0 and false switch it off like off", async () => {
  const leaks = [
    { RuleID: "r", File: "f", StartLine: 1, Commit: "abcdef0123" },
  ];
  for (const value of ["0", "false", "off"]) {
    const calls: string[] = [];
    const d = await setup({
      env: { GUARD_PUSH_SCAN: value },
      run: scanRun(leaks, calls),
    })(pre("Bash", "git push"));
    assert.equal(decision(d), undefined, value);
    assert.ok(!calls.some((c) => c.startsWith("gitleaks")), value);
  }
});

void test("one deadline covers the scan and the pr-batch lookups of a command; a scan out of time asks", async () => {
  const slow = async (): Promise<string | null> => {
    await new Promise((r) => setTimeout(r, 400));
    return null;
  };
  for (const command of ["gh pr create --fill", "git push"]) {
    const t0 = Date.now();
    const d = await setup({
      env: { GUARD_PUSH_SCAN: "on" },
      factsMs: 80,
      run: slow,
    })(pre("Bash", command));
    assert.ok(
      Date.now() - t0 < 250,
      `${command}: ${String(Date.now() - t0)} ms`,
    );
    assert.equal(decision(d)?.permissionDecision, "ask", command);
    assert.match(
      decision(d)?.permissionDecisionReason ?? "",
      /Secret scan could not run/,
      command,
    );
  }
});

void test("the pr-batch lookups get only the time the scan left; out of time fails open", async () => {
  let lookedUp = false;
  const run = async (argv: readonly string[]): Promise<string | null> => {
    if (argv[0] === "gitleaks") {
      await new Promise((r) => setTimeout(r, 60));
      return "[]";
    }
    if (argv.includes("@{u}")) return "origin/feat/x\n";
    if (argv.includes("rev-list")) return "1\n";
    if (argv[0] === "gh") {
      lookedUp = true;
      await new Promise((r) => setTimeout(r, 300));
    }
    return null;
  };
  const t0 = Date.now();
  const d = await setup({
    env: { GUARD_PUSH_SCAN: "on" },
    factsMs: 120,
    run,
  })(pre("Bash", "gh pr create --fill"));
  assert.ok(Date.now() - t0 < 250, `${String(Date.now() - t0)} ms`);
  assert.ok(lookedUp, "the lookup ran");
  // only the missing skill speaks: neither the clean scan nor the lookup out of time asks or denies on its own
  assert.match(decision(d)?.permissionDecisionReason ?? "", /requires a skill/);
});

void test("pr-batch at the hook: a deny logs reason=none, an accepted split logs its reason every time", async () => {
  const run = async (argv: readonly string[]): Promise<string | null> => {
    await Promise.resolve();
    const line = argv.join(" ");
    if (line === "git branch --show-current") return "feat/new\n";
    if (line === "git symbolic-ref --short refs/remotes/origin/HEAD")
      return "origin/main\n";
    if (line === "git rev-parse --show-toplevel") return "/r\n";
    if (argv[1] === "merge-base") return "base\n";
    if (argv[1] === "diff") return "src/a.ts\n";
    if (argv[1] === "worktree")
      return "worktree /r\nbranch refs/heads/feat/new\n";
    if (argv[0] === "gh")
      return JSON.stringify([
        { number: 7, headRefName: "feat/old", files: [{ path: "src/a.ts" }] },
      ]);
    return null;
  };
  const events: [string, Record<string, unknown>][] = [];
  const h = setup({
    env: { GUARD_PUSH_SCAN: "off" },
    run,
    random: () => 0.99,
    emit: (e, a) => {
      events.push([e, a]);
    },
  });
  await h({ hook_event_name: "UserPromptSubmit", prompt: "/ship" });
  const denied = decision(await h(pre("Bash", "gh pr create --fill")));
  assert.equal(denied?.permissionDecision, "deny");
  assert.match(denied.permissionDecisionReason ?? "", /PR #7 already touches/);
  const splitCommand = (reason: string) =>
    `gh pr create --body "x\nSplit-Reason: ${reason}"`;
  assert.equal(
    decision(await h(pre("Bash", splitCommand("other-owner")))),
    undefined,
  );
  assert.equal(
    decision(await h(pre("Bash", splitCommand("other-owner")))),
    undefined,
  );
  const invalid = decision(await h(pre("Bash", splitCommand("because"))));
  assert.equal(invalid?.permissionDecision, "deny");
  const logged = events
    .filter(([e, a]) => e === "guard.decision" && a.rule === "pr-batch")
    .map(([, a]) => [a.action, a.reason]);
  assert.deepEqual(logged, [
    ["deny", "none"],
    ["allow", "other-owner"],
    ["allow", "other-owner"],
    ["deny", "invalid"],
  ]);
});

// A run of 100k digits took the quadratic redirect scan about 50 s, past the 30 s hook budget, so the hook timed out and
// the command ran unjudged (#310). Through the real hook it is judged at once, and a risky command after it still asks.
void test("a 100k-digit word is judged well within the hook budget (#310)", () => {
  const script = fileURLToPath(new URL("./guard.mjs", import.meta.url));
  const digits = "1".repeat(100_000);
  for (const [command, want] of [
    [`nice -${digits}`, null],
    [`echo ${digits}; rm -rf src`, "ask"],
  ] as const) {
    const started = Date.now();
    const r = hookSync(
      script,
      ["PreToolUse"],
      JSON.stringify({
        hook_event_name: "PreToolUse",
        tool_name: "Bash",
        tool_input: { command },
        cwd: tmpdir(),
        session_id: "s",
      }),
      {
        timeout: 30_000,
        env: {
          ...process.env,
          GUARD_OTEL: "off",
          GUARD_PUSH_SCAN: "off",
          GUARD_LIFECYCLE: "off",
          GUARD_UNATTENDED: "",
          AGENT_RUN_EVENTS_FILE: "",
          CLAUDE_PLUGIN_DATA: mkdtempSync(join(tmpdir(), "guard-test-")),
        },
      },
    );
    const took = Date.now() - started;
    assert.equal(r.status, 0, r.stderr);
    assert.ok(took < 10_000, `took ${String(took)} ms`);
    if (want) assert.match(r.stdout, /"permissionDecision":"ask"/);
    else assert.equal(r.stdout, "");
  }
});
