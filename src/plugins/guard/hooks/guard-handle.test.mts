import assert from "node:assert/strict";
import {
  mkdtempSync,
  writeFileSync,
  mkdirSync,
  existsSync,
  readFileSync,
} from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { basename, join } from "node:path";
import { test } from "node:test";
import type { HostFacts } from "../core/types.mjs";
import { fallbackDataDir } from "../runtime/services/data.mjs";
import { handle } from "../runtime/handlers/handle.mjs";
import { inWorkTree } from "../runtime/handlers/on-stale.mjs";
import { pythonManager } from "../runtime/services/host-facts.mjs";
import { sessionStore } from "../runtime/services/session-store.mjs";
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

const decision = (out: HandleResult): HookSpecificOutput | undefined => {
  if (!out.stdout) return undefined;
  const parsed = JSON.parse(out.stdout) as HookOutputPayload;
  return parsed.hookSpecificOutput;
};

// A throwaway repo with the given files (path -> content), returning its root.
const repo = (files: Record<string, string>): string => {
  const root = mkdtempSync(join(tmpdir(), "guard-repo-"));
  mkdirSync(join(root, ".git"));
  for (const [f, body] of Object.entries(files)) {
    mkdirSync(join(root, f, ".."), { recursive: true });
    writeFileSync(join(root, f), body);
  }
  return root;
};

interface EventFileLine {
  cmd_hash?: string;
  decision?: string;
  rule?: string;
  span_id?: string;
  trace_id?: string;
  ts?: string;
}

interface AntigravityResponse {
  decision?: string;
  reason?: string;
}

void test("the Skill tool (either harness spelling) and a typed slash command count as loaded", async () => {
  const cases: readonly ExtendedHookInput[] = [
    {
      hook_event_name: "PreToolUse",
      tool_name: "Skill",
      tool_input: { skill: "dev-tools:conventional-commits" },
    },
    {
      hook_event_name: "PreToolUse",
      tool_name: "skill",
      tool_input: { skill: "ship" },
    },
    { hook_event_name: "UserPromptSubmit", prompt: "/ship please" },
  ];
  for (const load of cases) {
    const h = setup();
    await h(load);
    assert.equal(
      decision(await h(pre("Bash", "git commit"))),
      undefined,
      load.tool_name ?? load.prompt ?? "",
    );
  }
});

void test("Codex, pi and opencode ways of loading a skill count as loaded", async () => {
  const cases: readonly ExtendedHookInput[] = [
    { hook_event_name: "UserPromptSubmit", prompt: "$ship now" },
    { hook_event_name: "UserPromptSubmit", prompt: "/skill:ship" },
    pre(
      "Bash",
      "sed -n 1,200p /x/plugins/cache/h/dev-tools/1.0.0/skills/ship/SKILL.md",
    ),
    {
      hook_event_name: "PreToolUse",
      tool_name: "read",
      tool_input: {
        path: "C:\\Users\\me\\.pi\\agent\\git\\harness\\plugins\\dev-tools\\skills\\ship\\SKILL.md",
      },
    },
    {
      hook_event_name: "PreToolUse",
      tool_name: "skill",
      tool_input: { name: "ship" },
    },
  ];
  for (const load of cases) {
    const h = setup();
    await h(load);
    assert.equal(
      decision(await h(pre("Bash", "git commit"))),
      undefined,
      JSON.stringify(load),
    );
  }
});

void test("GUARD_UNATTENDED set once by a command holds for the rest of the session, subagents included (G23)", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "guard-test-"));
  const h = (
    input: ExtendedHookInput,
    env: Record<string, string | undefined> = {},
  ): Promise<HandleResult> =>
    handle(
      { session_id: "s1", cwd: "/", ...input },
      {
        dataDir,
        env,
        hostFacts: calm,
        run: async () => {
          await Promise.resolve();
          return null;
        },
        pythonManager,
      },
    );
  assert.equal(
    decision(await h(pre("Bash", "rm -rf ~/x")))?.permissionDecision,
    "ask",
  );
  await h(pre("Bash", "GUARD_UNATTENDED=1 git rebase origin/main"));
  for (const input of [
    pre("Bash", "rm -rf ~/x"),
    { ...pre("Bash", "git branch -D x"), agent_id: "a1" },
  ]) {
    const d = decision(await h(input));
    const cmd =
      (input.tool_input as { command?: string } | undefined)?.command ?? "";
    assert.ok(d);
    assert.equal(d.permissionDecision, "deny", cmd);
    assert.match(d.permissionDecisionReason ?? "", /Unattended run/);
  }
  assert.equal(
    decision(await h({ ...pre("Bash", "rm -rf ~/x"), session_id: "s2" }))
      ?.permissionDecision,
    "ask",
    "another session is not affected",
  );
  await h(pre("Bash", "export GUARD_UNATTENDED=0"));
  assert.equal(
    decision(await h(pre("Bash", "rm -rf ~/x")))?.permissionDecision,
    "ask",
  );
  assert.equal(
    decision(await h(pre("Bash", "rm -rf ~/x"), { GUARD_UNATTENDED: "1" }))
      ?.permissionDecision,
    "deny",
    "the launcher environment wins",
  );
  assert.equal(
    decision(await h(pre("Bash", "export GUARD_UNATTENDED=1; rm -rf ~/x")))
      ?.permissionDecision,
    "deny",
    "set in the same command",
  );
  assert.equal(
    decision(await h(pre("Bash", "rm -rf ~/x")))?.permissionDecision,
    "ask",
    "a denied command does not switch the session",
  );
  await h(pre("Bash", "export GUARD_UNATTENDED=1"));
  assert.match(
    decision(await h(pre("Bash", "rm -rf ~/x")))?.permissionDecisionReason ??
      "",
    /switched on by a command in this session/,
  );
  await h(pre("Bash", "unset GUARD_UNATTENDED"));
  assert.equal(
    decision(await h(pre("Bash", "rm -rf ~/x")))?.permissionDecision,
    "ask",
  );
});

void test("SessionEnd keeps the session state, so a resumed session remembers its skills", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "guard-test-"));
  const deps: HandleDeps = {
    dataDir,
    env: {},
    hostFacts: calm,
    run: async () => {
      await Promise.resolve();
      return null;
    },
  };
  await handle(
    {
      session_id: "x",
      hook_event_name: "UserPromptSubmit",
      prompt: "/ship",
    },
    deps,
  );
  await handle({ session_id: "x", hook_event_name: "SessionEnd" }, deps);
  assert.ok(existsSync(join(dataDir, "sessions", "x.jsonl")));
  assert.equal(
    decision(
      await handle(
        { ...pre("Bash", 'git commit -m "fix: x"'), session_id: "x" },
        deps,
      ),
    ),
    undefined,
  );
});

void test("a spawn that bypasses the typed agents gets a routing hint, never a decision (Claude Agent and Task, Copilot task)", async () => {
  const spawnInput = (
    tool_name: string,
    tool_input: Record<string, unknown>,
  ): ExtendedHookInput => ({
    hook_event_name: "PreToolUse",
    tool_name,
    tool_input: { prompt: "p", description: "d", ...tool_input },
  });
  const events: [string, unknown, unknown][] = [];
  const h = setup({
    emit: (event, attrs) => {
      events.push([event, attrs.rule, attrs.cmd_class]);
    },
  });
  const plan = decision(
    await h(spawnInput("Agent", { subagent_type: "Plan" })),
  );
  assert.equal(plan?.permissionDecision, undefined);
  assert.match(plan?.additionalContext ?? "", /Routing hint.*dev-tools:driver/);
  assert.equal(
    decision(await h(spawnInput("Task", { subagent_type: "Plan" }))),
    undefined,
  ); // once per session
  assert.match(
    decision(
      await h(
        spawnInput("Task", {
          subagent_type: "general-purpose",
          model: "opus",
        }),
      ),
    )?.additionalContext ?? "",
    /untyped spawn on opus/,
  );
  assert.match(
    decision(
      await setup()(
        spawnInput("task", {
          agent_type: "dev-tools:driver",
          model: "claude-opus-4.7",
        }),
      ),
    )?.additionalContext ?? "",
    /overrides it/,
  );
  assert.equal(
    decision(
      await setup()(spawnInput("Agent", { subagent_type: "dev-tools:driver" })),
    ),
    undefined,
  );
  assert.equal(
    decision(await setup()(spawnInput("task", { subagent_type: "general" }))),
    undefined,
  ); // opencode: no model on a spawn
  assert.match(
    decision(
      await setup()(
        spawnInput("spawn_agent", {
          agent_type: "default",
          model: "gpt-6-astra",
        }),
      ),
    )?.additionalContext ?? "",
    /untyped spawn on gpt-6-astra/,
  ); // Codex
  assert.match(
    decision(
      await setup()(
        spawnInput("runSubagent", {
          agentName: "driver",
          model: "Claude Opus 4.7 (copilot)",
        }),
      ),
    )?.additionalContext ?? "",
    /overrides it/,
  ); // VS Code
  assert.equal(
    decision(await setup()(spawnInput("runSubagent", {}))),
    undefined,
  ); // VS Code: no agentName runs a copy of the current agent
  assert.deepEqual(events, [
    ["guard.reminder", "routing-plan", "routing"],
    ["guard.reminder", "routing-model", "routing"],
  ]);
});

void test("parallel hooks keep every loaded skill: facts are appended, not rewritten", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "guard-test-"));
  const deps: HandleDeps = {
    dataDir,
    env: {},
    hostFacts: calm,
    run: async () => {
      await Promise.resolve();
      return null;
    },
    knownSkills: new Set(),
  };
  const names = Array.from({ length: 30 }, (_, i) => `skill-${String(i)}`);
  await Promise.all(
    names.map((n) =>
      handle(
        {
          session_id: "p",
          hook_event_name: "PreToolUse",
          tool_name: "Skill",
          tool_input: { skill: n },
        },
        deps,
      ),
    ),
  );
  assert.deepEqual(
    sessionStore(dataDir, "p").load().loaded.sort(),
    [...names].sort(),
  );
});

void test("Copilot CLI: a subagent hook names its own session and the parent in parent_agent_id; skills are shared, reminders its own (#172)", async () => {
  // pytest is heavy: the host rule's once-a-session routing (#437) is not what this judges
  const h = setup({ env: { GUARD_HOST_CHECK: "off" } });
  const child = {
    session_id: "c1",
    agent_id: "c1",
    parent_agent_id: "s1",
  };
  await h({
    hook_event_name: "PreToolUse",
    tool_name: "Skill",
    tool_input: { skill: "ship" },
    ...child,
  });
  assert.equal(
    decision(await h(pre("Bash", 'git commit -m "fix: x"'))),
    undefined,
    "the subagent's skill load covers the main agent",
  );
  const hinted = async (extra: ExtendedHookInput): Promise<boolean> =>
    Boolean(
      decision(await h({ ...pre("Bash", "pytest -q"), ...extra }))
        ?.additionalContext,
    );
  assert.equal(await hinted(child), true);
  assert.equal(await hinted(child), false, "once for the subagent");
  assert.equal(await hinted({}), true, "the main agent gets its own");
});

void test("a plain read of non-secret files is allowed outright, so no harness prompt stalls it (G24)", async () => {
  const repoDir = mkdtempSync(join(tmpdir(), "guard-repo-"));
  mkdirSync(join(repoDir, ".git"));
  const h0 = setup();
  const h = (input: ExtendedHookInput): Promise<HandleResult> =>
    h0({ cwd: repoDir, ...input });
  for (const c of [
    "sed -n 36,56p internal/contract/testdata/harness/factory.md",
    "cd sub && sed -n 36,56p internal/contract/x.md",
    "head -n 20 README.md",
    "cat a.txt b.txt",
    "tail -50 log/app.log",
  ]) {
    const d = decision(await h(pre("Bash", c)));
    assert.equal(d?.permissionDecision, "allow", c);
  }
  for (const c of [
    "cat .env",
    "cat ~/.ssh/config",
    "head internal/token/token.go",
    "cat secrets.yaml",
    "cat a.txt > b.txt",
    "cat $F",
    "sed -n '1w out' f",
    "sed -n 1,5p f | sh",
    "cat a; rm -rf b",
    "cat /dev/stdin",
    "less ~/.aws/config",
    "cat id_ed25519",
    "cd /r/.claude/worktrees/m4 && sed -n 36,56p x.md",
    "cat /etc/hosts",
    "cat env:GH_PAT",
    "cat C:/Users/me/AppData/Roaming/gh/hosts.yml",
  ]) {
    assert.notEqual(
      decision(await h(pre("Bash", c)))?.permissionDecision,
      "allow",
      c,
    );
  }
  assert.equal(
    decision(
      await setup({ noAsk: true })({
        cwd: repoDir,
        ...pre("Bash", "cat a.txt"),
      }),
    )?.permissionDecision,
    undefined,
    "Codex: no allow, it has no prompt for this",
  );
  // #208: only inside a work tree that is not the home directory's.
  const home = mkdtempSync(join(tmpdir(), "guard-home-"));
  const inHome = setup({ env: { HOME: home } });
  assert.equal(
    decision(
      await inHome({ cwd: home, ...pre("Bash", "cat .codex/auth2.json") }),
    )?.permissionDecision,
    undefined,
    "cwd at $HOME",
  );
  mkdirSync(join(home, ".git"));
  mkdirSync(join(home, ".config"));
  assert.equal(
    decision(
      await inHome({
        cwd: join(home, ".config"),
        ...pre("Bash", "cat glab-cli/config.yml"),
      }),
    )?.permissionDecision,
    undefined,
    "a dotfiles repo at $HOME",
  );
  assert.equal(
    decision(await h0(pre("Bash", "cat a.txt")))?.permissionDecision,
    undefined,
    "no cwd",
  );
  const plain = mkdtempSync(join(tmpdir(), "guard-plain-"));
  assert.equal(
    decision(await inHome({ cwd: plain, ...pre("Bash", "cat a.txt") }))
      ?.permissionDecision,
    undefined,
    "an existing dir outside any work tree",
  );
  // Windows: a home spelled in another case is still home.
  assert.equal(inWorkTree(home, { HOME: home.toUpperCase() }, "win32"), false);
  assert.equal(inWorkTree(home, { HOME: home.toUpperCase() }, "linux"), true);
});

void test("without a session id nothing is kept, and the fallback data dir is per user", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "guard-test-"));
  await handle(
    {
      hook_event_name: "PreToolUse",
      tool_name: "Skill",
      tool_input: { skill: "ship" },
    },
    {
      dataDir,
      env: {},
      hostFacts: calm,
      run: async () => {
        await Promise.resolve();
        return null;
      },
    },
  );
  assert.equal(existsSync(join(dataDir, "sessions")), false);
  const uid =
    typeof process.getuid === "function" ? process.getuid() : undefined;
  const username = userInfo().username;
  assert.match(
    fallbackDataDir(),
    new RegExp(`guard-plugin-${String(uid ?? username)}$`),
  );
});

void test("a SKILL.md counts as loaded only when read under a skill root, never when written", async () => {
  const committed = async (
    load: ExtendedHookInput,
  ): Promise<string | undefined> => {
    const h = setup();
    await h(load);
    return decision(await h(pre("Bash", "git commit")))?.permissionDecision;
  };
  const cached =
    "/Users/me/.claude/plugins/cache/giocaizzi-harness/dev-tools/1.24.0/skills/ship/SKILL.md";
  assert.equal(
    await committed({
      hook_event_name: "PreToolUse",
      tool_name: "Write",
      tool_input: { file_path: cached, content: "x" },
    }),
    "deny",
  );
  assert.equal(await committed(pre("Bash", `sed -i s/a/b/ ${cached}`)), "deny");
  assert.equal(
    await committed({
      hook_event_name: "PreToolUse",
      tool_name: "Read",
      tool_input: { file_path: "/tmp/scratch/skills/ship/SKILL.md" },
    }),
    "deny",
  );
  assert.equal(
    await committed(pre("Bash", "echo skills/ship/SKILL.md")),
    "deny",
  );
  assert.equal(
    await committed({
      hook_event_name: "PreToolUse",
      tool_name: "Read",
      tool_input: { file_path: cached },
    }),
    undefined,
  );
  assert.equal(
    await committed(pre("Bash", "cat plugins/dev-tools/skills/ship/SKILL.md")),
    undefined,
  );
});

void test("a registered run: the approval, takeover and protected labels cannot be added or removed; attended or outside a run, they can", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "guard-run-"));
  const inRun = registered();
  const add = (label: string): ExtendedHookInput => ({
    ...pre("Bash", `gh issue edit 70 --add-label ${label}`),
    cwd,
  });
  const denied = decision(await inRun(add("agent-ok")));
  assert.ok(denied);
  assert.equal(denied.permissionDecision, "deny");
  assert.match(
    denied.permissionDecisionReason ?? "",
    /registered for this run/,
  );
  assert.equal(
    decision(
      await inRun({
        ...pre(
          "Bash",
          "gh api repos/o/r/issues/70/labels -f labels[]=agent-ok",
        ),
        cwd,
      }),
    )?.permissionDecision,
    "deny",
  );
  assert.equal(
    decision(
      await inRun({
        ...pre("Bash", "gh pr edit 3 --add-label agent-ok"),
        cwd,
      }),
    )?.permissionDecision,
    "deny",
  );
  assert.equal(decision(await inRun(add("needs-owner"))), undefined);
  const takeover = decision(await inRun(add("factory-takeover")));
  assert.ok(takeover);
  assert.equal(takeover.permissionDecision, "deny");
  assert.match(takeover.permissionDecisionReason ?? "", /owner's to apply/);
  const configured = registered({
    labels: {
      approval: "go-ahead",
      takeover: "hand-over",
      protected: ["acme-parked"],
    },
  });
  for (const label of ["go-ahead", "hand-over", "acme-parked"]) {
    assert.equal(
      decision(await configured(add(label)))?.permissionDecision,
      "deny",
      label,
    );
  }
  assert.equal(
    decision(await configured(add("agent-ok"))),
    undefined,
    "only the registered names",
  );
  const unsure = registered({ requires: ["labels"] });
  const unsureDeny = decision(await unsure(add("needs-owner")));
  assert.ok(unsureDeny);
  assert.equal(
    unsureDeny.permissionDecision,
    "deny",
    "a registration that requires labels but names none denies every label change",
  );
  assert.match(unsureDeny.permissionDecisionReason ?? "", /names no labels/);
  assert.equal(
    decision(
      await unsure({
        ...pre("Bash", "gh issue view 70 --json labels"),
        cwd,
      }),
    ),
    undefined,
    "reads still pass",
  );
  assert.equal(
    decision(
      await registered(DEFAULT_REG, { AGENT_RUN_MODE: "attended" })(
        add("agent-ok"),
      ),
    ),
    undefined,
    "attended: the shell rules do not apply",
  );
  assert.equal(
    decision(await setup({ env: {} })(add("agent-ok"))),
    undefined,
    "no run active: allowed",
  );
  assert.equal(
    decision(await setup({ env: {} })(add("factory-takeover"))),
    undefined,
    "an attended run removes or adds it freely",
  );
});

void test("Antigravity payload: toolCall on run_command evaluates decisions and returns top-level decision and reason", async () => {
  const h = setup();
  const uv = repo({ "uv.lock": "" });
  const pipCall: ExtendedHookInput = {
    conversationId: "agy-s1",
    cwd: uv,
    workspacePaths: [uv],
    toolCall: {
      name: "run_command",
      args: { CommandLine: "pip install requests" },
    },
  };
  const deniedOut = await h(pipCall);
  assert.ok(deniedOut.stdout);
  const deniedJson = JSON.parse(deniedOut.stdout) as AntigravityResponse;
  assert.equal(deniedJson.decision, "deny");
  assert.match(deniedJson.reason ?? "", /uses uv/);

  const resetCall: ExtendedHookInput = {
    conversationId: "agy-s1",
    workspacePaths: [uv],
    toolCall: {
      name: "run_command",
      args: { CommandLine: "git reset --hard" },
    },
  };
  const askOut = await h(resetCall);
  assert.ok(askOut.stdout);
  const askJson = JSON.parse(askOut.stdout) as AntigravityResponse;
  assert.equal(askJson.decision, "ask");
  assert.match(askJson.reason ?? "", /git reset --hard/);
});

void test("a registered run: an edit tool never changes a protected path; the registration's exemption, attended and no run allow it", async () => {
  const repo = mkdtempSync(join(tmpdir(), "guard-repo-"));
  mkdirSync(join(repo, ".git"));
  mkdirSync(join(repo, "src"));
  const file = (...p: string[]): string => join(repo, ...p);
  const edit = (tool: string, path: string, cwd = repo): ExtendedHookInput => ({
    hook_event_name: "PreToolUse",
    tool_name: tool,
    tool_input: { file_path: path, content: "x" },
    cwd,
  });
  const inRun = registered(DEFAULT_REG, {
    CLAUDE_PLUGIN_DATA: mkdtempSync(join(tmpdir(), "guard-data-")),
    AGENT_RUN_PROTECTED_PATHS: "infra/**\n.factory/runs/*/*/secret/**",
  });
  for (const [tool, path] of [
    ["Write", file(".github", "workflows", "ci.yml")],
    ["Edit", file(".GITHUB", "workflows", "ci.yml")],
    ["Write", file(".github", "runs", "12", "r1", "notes.md")],
    ["Write", file(".factory", "config.yaml")],
    ["Write", file(".factory", "runs", "12", "r1", "secret", "k.md")],
    ["Write", file("infra", "main.tf")],
    ["MultiEdit", file("src", "..", ".github", "x.yml")],
  ] as const) {
    const d = decision(await inRun(edit(tool, path)));
    assert.ok(d, path);
    assert.equal(d.permissionDecision, "deny", path);
    assert.match(d.permissionDecisionReason ?? "", /protected path/, path);
  }
  const rel = decision(await inRun(edit("Write", ".github/x.yml")));
  assert.equal(rel?.permissionDecision, "deny", "a relative path from the cwd");
  assert.match(rel.permissionDecisionReason ?? "", /`\.github\/x\.yml`/);
  const sub = decision(
    await inRun(edit("Write", "../.github/x.yml", file("src"))),
  );
  assert.equal(sub?.permissionDecision, "deny", "relative to the repo root");
  for (const path of [
    file(".factory", "runs", "12", "r1", "notes.md"),
    file("src", "a.ts"),
    file("README.md"),
    join(tmpdir(), "outside-the-repo.md"),
  ]) {
    assert.notEqual(
      decision(await inRun(edit("Write", path)))?.permissionDecision,
      "deny",
      path,
    );
  }
  const attended = registered(DEFAULT_REG, { AGENT_RUN_MODE: "attended" });
  assert.equal(
    decision(await attended(edit("Write", file(".github", "x.yml")))),
    undefined,
    "attended",
  );
  assert.equal(
    decision(await setup()(edit("Write", file(".github", "x.yml")))),
    undefined,
    "no run",
  );
});

void test("a registration that fails denies every tool with run-registration, whatever the tool", async () => {
  const dir = mkdtempSync(join(tmpdir(), "guard-run-"));
  const events = join(dir, "events.jsonl");
  const sent: Record<string, unknown>[] = [];
  const h = setup({
    env: {
      AGENT_RUN_ID: "r1",
      AGENT_RUN_MANIFEST: join(dir, "missing.json"),
      AGENT_RUN_EVENTS_FILE: events,
    },
    runVet: RO,
    emit: (e, a) => {
      if (e === "guard.decision") sent.push(a);
    },
  });
  for (const input of [
    pre("Bash", "ls"),
    {
      hook_event_name: "PreToolUse",
      tool_name: "Edit",
      tool_input: { file_path: "/x/a.ts" },
    },
    {
      hook_event_name: "PreToolUse",
      tool_name: "Read",
      tool_input: { file_path: "/x/a.ts" },
    },
    {
      hook_event_name: "PreToolUse",
      tool_name: "Skill",
      tool_input: { skill: "ship" },
    },
  ] satisfies ExtendedHookInput[]) {
    const d = decision(await h(input));
    assert.ok(d, String(input.tool_name));
    assert.equal(d.permissionDecision, "deny", String(input.tool_name));
    assert.match(
      d.permissionDecisionReason ?? "",
      /^Run registration failed: /,
    );
    // the run id is not echoed; the temp dir's random name (in any spelling of its path) can hold "r1", so it is cut
    // out first
    assert.doesNotMatch(
      (d.permissionDecisionReason ?? "").replaceAll(basename(dir), ""),
      /r1/,
    );
  }
  const lines = readFileSync(events, "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l) as EventFileLine);
  assert.equal(lines.length, 4);
  assert.ok(lines.every((l) => l.rule === "run-registration"));
  assert.equal(lines.filter((l) => l.cmd_hash !== undefined).length, 1);
  assert.ok(
    sent.every((a) => a.rule === "run-registration" && a.action === "deny"),
  );
  assert.equal(sent.length, 4);
  // AGENT_RUN_ID alone, and the manifest alone, are registration failures too.
  for (const env of [
    { AGENT_RUN_ID: "r1" },
    { AGENT_RUN_MANIFEST: "/x/m.json" },
  ]) {
    const d = decision(await setup({ env, runVet: RO })(pre("Bash", "ls")));
    assert.equal(d?.permissionDecision, "deny", JSON.stringify(env));
  }
});
