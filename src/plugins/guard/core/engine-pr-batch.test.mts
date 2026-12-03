import assert from "node:assert/strict";
import { test } from "node:test";
import {
  evaluateCommand,
  prBatchFacts,
  pushScanFacts,
  cmdClass,
} from "./engine.mjs";
import { rules } from "./rules.mjs";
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

// ---- pr-batch

interface BatchWorld {
  below?: string[];
  common?: string;
  contains?: Record<string, string[]>;
  diffs?: Record<string, string>;
  branch?: string;
  changed?: string;
  fail?: boolean;
  prs?: object[];
  trees?: string;
}
const fakeBatch =
  (world: BatchWorld = {}, calls: string[][] = []) =>
  (argv: string[]) => {
    calls.push(argv);
    const line = argv.join(" ");
    if (line === "git branch --show-current")
      return `${world.branch ?? "feat/new"}\n`;
    if (line === "git symbolic-ref --short refs/remotes/origin/HEAD")
      return "origin/main\n";
    if (line === "git rev-parse --show-toplevel") return "/r\n";
    if (line === "git rev-parse --git-common-dir")
      return `${world.common ?? ".git"}\n`;
    if (argv[1] === "merge-base" && argv[2] === "--is-ancestor") {
      const head = defined(argv[3]).replace("origin/", "");
      if (argv[4] === "HEAD") return world.below?.includes(head) ? "" : null;
      const into = defined(argv[4]).replace("origin/", "");
      return world.contains?.[into]?.includes(head) ? "" : null;
    }
    if (argv[1] === "merge-base") return "base\n";
    if (argv[1] === "diff") {
      const from = defined(argv[3]).split("..")[0] ?? "";
      return world.diffs?.[from] ?? world.changed ?? "src/a.ts\n";
    }
    if (argv[1] === "worktree")
      return world.trees ?? "worktree /r\nbranch refs/heads/feat/new\n";
    if (argv[0] === "gh")
      return world.fail ? null : JSON.stringify(world.prs ?? []);
    return null;
  };
const pr = (number: number, head: string, ...paths: string[]) => ({
  number,
  headRefName: head,
  files: paths.map((path) => ({ path })),
});
const batch = async (
  command: string,
  world: BatchWorld = {},
  read: (path: string) => string | null = () => null,
  calls: string[][] = [],
) =>
  decide(command, {
    loadedSkills: SHIP_SKILLS,
    prBatch: await prBatchFacts(
      command,
      rules,
      fakeBatch(world, calls),
      {},
      read,
    ),
  });

void test("pr-batch: lockfiles, CHANGELOG and plugin manifests never count; no overlap, bot branches, the own branch and read errors pass", async () => {
  const shared = [
    "package-lock.json",
    "plugins/p/CHANGELOG.md",
    "plugins/p/.claude-plugin/plugin.json",
    "uv.lock",
  ];
  assert.equal(
    (
      await batch("gh pr create", {
        prs: [pr(7, "feat/old", ...shared)],
        changed: `${shared.join("\n")}\n`,
      })
    ).action,
    "allow",
  );
  assert.equal(
    (await batch("gh pr create", { prs: [pr(7, "feat/old", "src/z.ts")] }))
      .action,
    "allow",
    "no shared file",
  );
  assert.equal(
    (
      await batch("gh pr create", {
        prs: [pr(7, "dependabot/npm/x", "src/a.ts")],
      })
    ).action,
    "allow",
  );
  assert.equal(
    (await batch("gh pr create", { prs: [pr(7, "feat/new", "src/a.ts")] }))
      .action,
    "allow",
    "its own branch",
  );
  assert.equal(
    (
      await batch("gh pr create", {
        branch: "release-please--branches--main",
        prs: [pr(7, "feat/old", "src/a.ts")],
      })
    ).action,
    "allow",
  );
  assert.equal(
    (await batch("gh pr create", { fail: true })).action,
    "allow",
    "gh failure fails open",
  );
  assert.equal(
    (await prBatchFacts("gh pr create", rules, () => null, {}))[""]?.overlaps
      .length,
    0,
  );
});

void test("pr-batch and push scan data: reasons and ignore globs are rules data; other commands are not matched", async () => {
  assert.deepEqual(rules.prBatch?.reasons, [
    "separate-release",
    "sensitive-change",
    "forced-stack",
    "other-owner",
  ]);
  assert.ok(rules.prBatch.ignore.includes("**/package-lock.json"));
  assert.deepEqual(
    await prBatchFacts("gh pr view 3", rules, fakeBatch(), {}),
    {},
  );
  assert.deepEqual(
    await pushScanFacts("git status", rules, fakeScan(), {}),
    {},
  );
  assert.equal(cmdClass("push-scan", "git push"), "git-history");
});

// A chained command is two PRs: each create is judged on its own --base, never on the first create's (#440).
void test("pr-batch: each create of a chained command is judged on its own base (#440)", async () => {
  const world = {
    below: ["feat/a"],
    changed: "src/a.ts\nsrc/b.ts\n",
    diffs: { "origin/feat/a": "src/b.ts\n" },
    prs: [pr(7, "feat/a", "src/a.ts")],
  };
  for (const c of [
    "gh pr create --base feat/a --fill; gh pr create --fill",
    "gh pr create --base feat/a --fill && gh pr create --base main --fill",
    "gh pr create --fill; gh pr create --base feat/a --fill",
  ]) {
    const d = await batch(c, world);
    assert.equal(d.rule, "pr-batch", c);
    assert.match(defined(d.reason), /PR #7/, c);
  }
  assert.equal(
    (
      await batch(
        "gh pr create --base feat/a --fill; gh pr create -B feat/a --fill",
        world,
      )
    ).action,
    "allow",
  );
  const facts = await prBatchFacts(
    "gh pr create --base feat/a --fill; gh pr create --fill",
    rules,
    fakeBatch(world),
    {},
  );
  assert.deepEqual(Object.keys(facts), ["", "#2"]);
  assert.deepEqual(facts[""]?.overlaps, []);
  assert.equal(facts["#2"]?.overlaps[0]?.number, 7);
});

// `gh stack submit` bases each layer on the one below in its own stack: only those (and the stack's trunk) are no
// overlap. A stack whose bottom branch was cut from another open PR's head carries that PR's files (#440).
const stackFile = (stacks: object[], schemaVersion = 1) =>
  JSON.stringify({ schemaVersion, repository: "github.com:o/r", stacks });
const layered = (branches: string[], trunk = "main") => ({
  trunk: { branch: trunk },
  branches: branches.map((branch) => ({ branch })),
});
void test("pr-batch: gh stack submit exempts only the layers of its own stack, read from gh-stack's state (#440)", async () => {
  const world = {
    branch: "feat/t",
    common: "/r/.git",
    below: ["feat/a", "feat/m", "feat/z"],
    changed: "src/a.ts\nsrc/m.ts\nsrc/t.ts\nsrc/z.ts\n",
    diffs: {
      "origin/feat/a": "src/m.ts\nsrc/t.ts\n",
      "origin/feat/m": "src/t.ts\n",
      "origin/feat/z": "src/a.ts\nsrc/m.ts\nsrc/t.ts\n",
    },
    prs: [pr(7, "feat/a", "src/a.ts"), pr(8, "feat/m", "src/m.ts")],
  };
  const state = (text: string | null) => (p: string) =>
    p === "/r/.git/gh-stack" ? text : null;
  const mine = stackFile([
    layered(["feat/x", "feat/y"]),
    layered(["feat/a", "feat/m", "feat/t"]),
  ]);
  assert.equal(
    (await batch("gh stack submit", world, state(mine))).action,
    "allow",
  );
  // The stack's bottom branch was cut from #6 (`feat/z`), which is no layer: #6 still overlaps.
  const cut = await batch(
    "gh stack submit",
    {
      ...world,
      prs: [...world.prs, pr(6, "feat/z", "src/z.ts")],
    },
    state(mine),
  );
  assert.equal(cut.rule, "pr-batch");
  assert.match(defined(cut.reason), /PR #6/);
  // A stack based on #6's branch (its trunk) holds #6.
  assert.equal(
    (
      await batch(
        "gh stack submit",
        { ...world, prs: [...world.prs, pr(6, "feat/z", "src/z.ts")] },
        state(stackFile([layered(["feat/a", "feat/m", "feat/t"], "feat/z")])),
      )
    ).action,
    "allow",
  );
  // No state, unreadable state, another schema, the branch in no stack or in two: every PR below overlaps.
  for (const [why, text] of [
    ["no file", null],
    ["not JSON", "{"],
    ["schema 2", stackFile([layered(["feat/a", "feat/m", "feat/t"])], 2)],
    ["no stack", stackFile([layered(["feat/a", "feat/m"])])],
    [
      "two stacks",
      stackFile([
        layered(["feat/a", "feat/m", "feat/t"]),
        layered(["feat/m", "feat/t"]),
      ]),
    ],
    ["odd shape", '{"schemaVersion":1,"stacks":[null,{"branches":"x"}]}'],
  ] as const) {
    const d = await batch("gh stack submit", world, state(text));
    assert.equal(d.rule, "pr-batch", why);
  }
  // A layer above the current branch is not below it.
  assert.equal(
    (
      await batch(
        "gh stack submit",
        { ...world, branch: "feat/m", below: ["feat/a"] },
        state(stackFile([layered(["feat/a", "feat/m", "feat/t"])])),
      )
    ).action,
    "allow",
  );
});
