import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { HostFacts } from "../core/types.mjs";
import { handle } from "../runtime/handlers/handle.mjs";
import {
  pythonManager,
  protectFacts,
} from "../runtime/services/host-facts.mjs";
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

void test("pythonManager reads the repo around cwd", () => {
  const cases: readonly [Record<string, string>, string | null][] = [
    [{ "uv.lock": "", "pyproject.toml": "[project]\n" }, "uv"],
    [{ "pyproject.toml": '[project]\nname = "x"\n' }, "uv"],
    [{ "pyproject.toml": "[project]\n", "requirements-dev.txt": "" }, "uv"],
    [{ "pyproject.toml": "[tool.poetry]\n" }, "poetry"],
    [{ "pyproject.toml": "[project]\n", "poetry.lock": "" }, "poetry"],
    [{ "Pipfile.lock": "" }, "pipenv"],
    [{ "requirements.txt": "" }, "pip"],
    [{ "pyproject.toml": "[tool.ruff]\n", "requirements.txt": "" }, "pip"],
    [{ "README.md": "" }, null],
  ];
  for (const [files, want] of cases) {
    assert.equal(pythonManager(repo(files)), want, JSON.stringify(files));
  }
  const nested = repo({ "uv.lock": "", "src/pkg/a.py": "" });
  assert.equal(pythonManager(join(nested, "src", "pkg")), "uv");
  assert.equal(pythonManager(join(nested, "missing")), "uv");
});

void test("a registered run: a shell write to a protected path is denied; AGENT_RUN_PROTECTED_PATHS adds globs (#213)", async () => {
  const testRepo = mkdtempSync(join(tmpdir(), "guard-protect-"));
  mkdirSync(join(testRepo, ".git"));
  mkdirSync(join(testRepo, "src"));
  const sub = join(testRepo, "src");
  const slash = (p: string): string => p.replace(/\\/g, "/");
  assert.deepEqual(
    protectFacts(sub),
    { root: slash(testRepo), cwd: slash(sub) },
    "root found above cwd",
  );
  const write = (command: string, cwd = testRepo): ExtendedHookInput => ({
    ...pre("Bash", command),
    cwd,
  });
  const inRun = (
    paths?: string,
  ): ((input: ExtendedHookInput) => Promise<HandleResult>) =>
    registered(
      DEFAULT_REG,
      paths === undefined ? {} : { AGENT_RUN_PROTECTED_PATHS: paths },
    );
  for (const paths of [undefined, "", "infra/**"]) {
    const d = decision(
      await inRun(paths)(write("echo x > .github/workflows/ci.yml")),
    );
    assert.ok(d);
    assert.equal(
      d.permissionDecision,
      "deny",
      `the floor is always on (${JSON.stringify(paths)})`,
    );
    assert.match(d.permissionDecisionReason ?? "", /protected path/);
    assert.equal(
      decision(
        await inRun(paths)(write("echo x > ../.factory/config.yaml", sub)),
      )?.permissionDecision,
      "deny",
      "relative to the repo root, from a subdirectory",
    );
  }
  assert.equal(
    decision(await inRun("infra/**")(write("echo x > infra/main.tf")))
      ?.permissionDecision,
    "deny",
    "an added glob",
  );
  assert.notEqual(
    decision(await inRun("")(write("echo x > infra/main.tf")))
      ?.permissionDecision,
    "deny",
    "not added: allowed",
  );
  assert.equal(
    decision(await inRun("infra/**")(write("echo x > ../infra/main.tf", sub)))
      ?.permissionDecision,
    "deny",
    "an added glob from a subdirectory",
  );
  assert.equal(
    decision(
      await inRun(undefined)(
        write(`echo x > ${slash(testRepo)}/.github/x`, sub),
      ),
    )?.permissionDecision,
    "deny",
    "an absolute path inside the repo",
  );
  assert.notEqual(
    decision(await inRun(undefined)(write("cat .github/workflows/ci.yml")))
      ?.permissionDecision,
    "deny",
    "reads pass",
  );
  // The run's own files under .factory/runs pass in every spelling; the rest of .factory stays protected; a listed glob wins (#302).
  for (const c of [
    "echo x > .factory/runs/12/checklist.md",
    `echo x > ${slash(testRepo)}/.factory/runs/12/result.json`,
    "echo x > $(git rev-parse --git-common-dir)/../.factory/runs/12/verdict-1.md",
    "printf x | tee ./.factory/runs/12/a",
  ]) {
    assert.notEqual(
      decision(await inRun(undefined)(write(c, sub)))?.permissionDecision,
      "deny",
      c,
    );
  }
  assert.notEqual(
    decision(
      await inRun(undefined)(
        write("echo x > ../.factory/runs/12/result.json", sub),
      ),
    )?.permissionDecision,
    "deny",
    "relative to the root, from a subdirectory",
  );
  for (const c of [
    "echo x > .factory/config.yaml",
    "echo x > .factory/runs/../config.yaml",
    "echo x > .factory/runs/x/../../config.yaml",
    "echo x > .factory/runs",
    "echo x > .factory/runs/12",
    "Move-Item '.factory\\runs\\12\\.. ' C:\\tmp\\x",
    "Move-Item .factory\\runs\\12\\... C:\\tmp\\x",
    "rm -r .factory/runs/12",
    "mv .factory/runs /tmp/x",
    "mv .factory/runs/12 /tmp/x",
    `echo x > ${slash(testRepo)}/.factory/runs/../config.yaml`,
  ]) {
    assert.equal(
      decision(await inRun(undefined)(write(c)))?.permissionDecision,
      "deny",
      c,
    );
  }
  assert.equal(
    decision(
      await inRun(".factory/runs/*/result.json")(
        write("echo x > .factory/runs/12/result.json"),
      ),
    )?.permissionDecision,
    "deny",
    "a listed glob under runs/ protects it",
  );
  assert.notEqual(
    decision(
      await inRun(".factory/runs/*/result.json")(
        write("echo x > .factory/runs/12/checklist.md"),
      ),
    )?.permissionDecision,
    "deny",
    "only what the glob names",
  );
  assert.notEqual(
    decision(
      await setup({ env: {} })(write("echo x > .github/workflows/ci.yml")),
    )?.permissionDecision,
    "deny",
    "no run: allowed",
  );
});
