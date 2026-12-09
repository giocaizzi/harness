import assert from "node:assert/strict";
import { test } from "node:test";
import {
  evaluateCommand,
  pushScanFacts,
  resetPushScanCache,
} from "./engine.mjs";
import { rules } from "./rules.mjs";
import type { ScanExecution } from "./features/push-scan.mjs";
import type { CommandEvaluationInput } from "./types.mjs";

function defined<T>(value: T | undefined | null): T {
  if (value === undefined || value === null)
    throw new Error("Missing expected value");
  return value;
}

const fresh = () => ({ reminded: new Set<string>() });
const calm = { load1: 2, freeGb: 100 };

const decide = (command: string, facts: Partial<CommandEvaluationInput> = {}) =>
  evaluateCommand({ command, state: fresh(), host: calm, rules, ...facts });

// ---- Push scan

const SHIP_SKILLS = new Set([
  "github-pull-requests",
  "repo-standard",
  "ship",
  "land",
]);

interface ScanWorld {
  // The leak rows gitleaks prints for the first pass and for the private-config pass.
  config?: object[];
  gitleaks?: "missing";
  leaks?: object[];
  // Commits per range (default 1); the key is the range as passed to rev-list.
  ahead?: Record<string, number>;
  upstream?: boolean;
  visibility?: string | null;
}
const fakeScan =
  (world: ScanWorld = {}, calls: string[][] = []) =>
  (argv: string[]) => {
    calls.push(argv);
    const line = argv.join(" ");
    if (argv[0] === "gitleaks") {
      if (world.gitleaks === "missing") return null;
      return JSON.stringify(
        argv.includes("--config") ? (world.config ?? []) : (world.leaks ?? []),
      );
    }
    if (argv.includes("@{u}") && argv.includes("--abbrev-ref"))
      return world.upstream === false ? null : "origin/feat/x\n";
    if (argv.includes("rev-list"))
      return `${String(world.ahead?.[argv.slice(3).join(" ")] ?? 1)}\n`;
    if (line === "git rev-parse --show-toplevel") return "/r\n";
    if (argv[0] === "gh")
      return world.visibility === undefined ? "PUBLIC\n" : world.visibility;
    return null;
  };
const leak = {
  RuleID: "aws-access-token",
  File: "app.env",
  StartLine: 3,
  Commit: "1234567890abcdef",
  Secret: "AKIAIOSFODNN7EXAMPLE",
  Match: "key = AKIAIOSFODNN7EXAMPLE",
};
const verdict = async (
  command: string,
  world: ScanWorld = {},
  env: Record<string, string> = {},
  calls: string[][] = [],
) =>
  decide(command, {
    loadedSkills: SHIP_SKILLS,
    pushScan: await pushScanFacts(command, rules, fakeScan(world, calls), env),
  });

void test("push scan: missing or unreadable gitleaks asks; a delete-only push is not scanned", async () => {
  const runs = [
    fakeScan({ gitleaks: "missing" }),
    (argv: string[]) =>
      argv[0] === "gitleaks" ? "not json" : fakeScan()(argv),
  ];
  for (const [index, run] of runs.entries()) {
    const d = decide("git push", {
      pushScan: await pushScanFacts("git push", rules, run, {}),
    });
    assert.equal(d.action, "ask");
    assert.equal(d.rule, "push-scan");
    assert.match(
      defined(d.reason),
      index === 0 ? /gitleaks not found/ : /invalid output/,
    );
  }
  const calls: string[][] = [];
  const facts = await pushScanFacts(
    "git push origin --delete feat/x && git push origin :feat/y",
    rules,
    fakeScan({}, calls),
    {},
  );
  assert.deepEqual(facts, {});
  assert.deepEqual(calls, []);
  const dir = await pushScanFacts('git -C "$X" push', rules, fakeScan(), {});
  assert.equal(decide('git -C "$X" push', { pushScan: dir }).action, "ask");
});

void test("push scan: missing, timed-out, and crashed gitleaks identify the failure", async () => {
  const cases: readonly [ScanExecution, RegExp][] = [
    [{ status: "not-found" }, /gitleaks not found/],
    [{ status: "timed-out", elapsedMs: 15_000 }, /timed out after 15 s/],
    [{ status: "crashed", exitCode: 23 }, /crashed with exit code 23/],
  ];
  for (const [failure, message] of cases) {
    const scans = await pushScanFacts(
      "git push",
      rules,
      fakeScan(),
      {},
      undefined,
      () => failure,
    );
    const d = decide("git push", { pushScan: scans });
    assert.equal(d.action, "ask");
    assert.match(defined(d.reason), message);
  }
});

void test("push scan: a quoted Set-Location prefix scans the pushed worktree ref", async () => {
  const cwd = ".claude/worktrees/normint-clock-skew";
  const command = `Set-Location '${cwd}'; git push origin HEAD:refs/heads/fix/normint-clock-skew`;
  const calls: { argv: string[]; cwd?: string }[] = [];
  const run = (
    argv: string[],
    workingDirectory?: string,
  ): Promise<string | null> => {
    calls.push({ argv, cwd: workingDirectory });
    if (argv.includes("@{u}")) return Promise.resolve("origin/main\n");
    if (argv.includes("rev-list")) return Promise.resolve("1\n");
    return Promise.resolve(null);
  };
  const scan = (
    argv: string[],
    workingDirectory?: string,
  ): Promise<ScanExecution> => {
    calls.push({ argv, cwd: workingDirectory });
    return Promise.resolve({ status: "ok", stdout: "[]" });
  };
  const facts = await pushScanFacts(command, rules, run, {}, undefined, scan);
  assert.equal(facts[cwd]?.status, "clean");
  assert.ok(
    calls.some(({ argv, cwd: dir }) => argv[0] === "gitleaks" && dir === cwd),
  );
  assert.ok(
    calls.some(
      ({ argv, cwd: dir }) =>
        argv.includes("rev-list") &&
        dir === cwd &&
        argv.includes("HEAD") &&
        !argv.includes("@{u}"),
    ),
  );
});

void test("push scan: the private-name pass runs only on a public repo (unknown counts as public) with the config set", async () => {
  const env = { GITLEAKS_PRIVATE_CONFIG: "/home/u/private.toml" };
  const named = { ...leak, RuleID: "private-org-acme-secret" };
  const world = { leaks: [], config: [named] };
  resetPushScanCache();
  const pub = await verdict("git push", world, env);
  assert.equal(pub.action, "deny");
  assert.match(
    defined(pub.reason),
    /Private-name scan: 1234567 app\.env:3 \(private-name\) names something that must not reach a public repo; describe it in its own terms/,
  );
  assert.doesNotMatch(defined(pub.reason), /acme-secret/);
  resetPushScanCache();
  for (const visibility of ["PRIVATE\n", "INTERNAL\n"]) {
    const calls: string[][] = [];
    const d = await verdict("git push", { ...world, visibility }, env, calls);
    assert.equal(d.action, "allow", visibility);
    assert.ok(!calls.some((c) => c.includes("--config")), visibility);
    resetPushScanCache();
  }
  const unknown = await verdict(
    "git push",
    { ...world, visibility: null },
    env,
  );
  assert.equal(unknown.action, "deny", "unknown visibility is public");
  resetPushScanCache();
  const noConfig = await verdict("git push", world, {});
  assert.equal(noConfig.action, "allow", "no config, no second pass");
  // the visibility is read once per repo
  resetPushScanCache();
  const calls: string[][] = [];
  const run = fakeScan({ ...world, config: [] }, calls);
  await pushScanFacts("git push", rules, run, env);
  await pushScanFacts("git push", rules, run, env);
  assert.equal(calls.filter((c) => c[0] === "gh").length, 1);
  resetPushScanCache();
});
