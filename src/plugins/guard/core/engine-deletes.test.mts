import assert from "node:assert/strict";
import { test } from "node:test";
import {
  evaluateCommand,
  worktreeFacts,
  removalTargets,
  branchFacts,
  branchTargets,
  regenFacts,
  regenerableName,
} from "./engine.mjs";
import { rules } from "./rules.mjs";
import type { CommandEvaluationInput, GitFixture } from "./types.mjs";

function defined<T>(value: T | undefined | null): T {
  if (value === undefined || value === null)
    throw new Error("Missing expected value");
  return value;
}

const fresh = () => ({ reminded: new Set<string>() });
const calm = { load1: 2, freeGb: 100 };

const decide = (command: string, facts: Partial<CommandEvaluationInput> = {}) =>
  evaluateCommand({ command, state: fresh(), host: calm, rules, ...facts });

// Fake git: one linked worktree per path with `ahead` unpushed commits and `status` porcelain output.
const fakeGit =
  (trees: Record<string, GitFixture | undefined>) => (argv: string[]) => {
    const t = trees[argv[2] ?? ""];
    if (!t) return null;
    if (argv[3] === "rev-parse")
      return t.main
        ? "/r/.git\n/r/.git\n\n"
        : `/r/.git/worktrees/x\n/r/.git\n${t.prefix ?? ""}\n`;
    if (argv[3] === "status") return t.status ?? "";
    if (argv[3] === "ls-files") return "";
    if (argv[3] === "rev-list")
      return t.fail ? null : `${String(t.ahead ?? 0)}\n`;
  };

// Fake git + gh for squash-merged worktrees: `ahead` commits on no remote, `pr` the merged PR head ('' none, null gh fails),
// `inPr` whether HEAD is contained in it. gh runs with the worktree root as cwd.
const fakeSquash =
  (trees: Record<string, GitFixture | undefined>) =>
  (argv: string[], cwd: string | undefined) => {
    const t = trees[(argv[0] === "gh" ? cwd : argv[2]) ?? ""];
    if (!t) return null;
    if (argv[0] === "gh") {
      if (argv.includes("--search")) return t.any ? "abc\n" : "";
      return t.pr == null ? null : `${t.pr}\n`;
    }
    if (argv[3] === "ls-remote")
      return t.archived ? `${ARCHIVE_OID}\trefs/archive/x\n` : "";
    if (argv[3] === "rev-parse")
      return `/r/.git/worktrees/x\n/r/.git\n\n${String(argv[2])}\n`;
    if (argv[3] === "status") return t.status ?? "";
    if (argv[3] === "ls-files") return "";
    if (argv[3] === "rev-list") return "2\n";
    if (argv[3] === "branch") return "fix/x\n";
    if (argv[3] === "merge-base")
      return argv[6] === ARCHIVE_OID
        ? t.archived
          ? ""
          : null
        : t.inPr === false
          ? null
          : "";
  };

const outcome = (
  command: string,
  facts: Partial<CommandEvaluationInput> = {},
) => {
  const d = evaluateCommand({
    command,
    state: fresh(),
    host: calm,
    readTool: true,
    rules,
    ...facts,
  });
  return d.remind
    ? `remind:${String(d.rule)}`
    : d.rule
      ? `${d.action}:${d.rule}`
      : d.action;
};

const ARCHIVE_OID = "a".repeat(40);
// Fake git + gh for branch deletes: `ahead` commits on no remote ref, `pr` the merged PR head, `inPr` the tip in it.
const fakeBranches =
  (branches: Record<string, GitFixture | undefined>) => (argv: string[]) => {
    const search = argv.indexOf("--search");
    // the fake tip of a branch is its name, so a search by tip finds the branch
    const key =
      search >= 0 ? argv[search + 1] : argv[0] === "gh" ? argv[4] : argv[5];
    const b = branches[key ?? ""];
    if (argv[0] === "gh") {
      if (search >= 0) return b?.any ? "abc\n" : "";
      return b?.pr == null ? null : `${b.pr}\n`;
    }
    if (argv[3] === "rev-parse")
      return argv.includes("--verify")
        ? `${(argv[5] ?? "").replace(/\^\{commit\}$/, "")}\n`
        : "/r\n";
    if (argv[3] === "symbolic-ref") return "origin/main\n";
    if (argv[3] === "cat-file") return "";
    // origin lists one archive ref; only a branch flagged `archived` sits inside it
    if (argv[3] === "ls-remote")
      return Object.values(branches).some((x) => x?.archived)
        ? `${ARCHIVE_OID}\trefs/archive/x\n`
        : "";
    if (!b) return null;
    if (argv[3] === "rev-list") return `${String(b.ahead ?? 0)}\n`;
    if (argv[3] === "merge-base")
      return argv[6] === ARCHIVE_OID
        ? b.archived
          ? ""
          : null
        : b.inPr === false
          ? null
          : "";
  };
const pr = (number: number, head: string, ...paths: string[]) => ({
  number,
  headRefName: head,
  files: paths.map((path) => ({ path })),
});

void test("worktrees: merged or pushed and clean is allowed, rm or git worktree remove", async () => {
  const run = fakeGit({
    "/r/.claude/worktrees/x": {},
    "C:\\r\\.claude\\worktrees\\x": {},
  });
  for (const c of [
    "rm -rf /r/.claude/worktrees/x",
    "git worktree remove --force /r/.claude/worktrees/x",
    "rm -rf /r/.claude/worktrees/x /tmp/y",
    "Remove-Item -Recurse -Force C:\\r\\.claude\\worktrees\\x",
  ]) {
    const worktrees = await worktreeFacts(c, {}, rules, run);
    assert.equal(decide(c, { worktrees }).action, "allow", c);
  }
});

void test("worktrees: unpushed, dirty, failing git, main checkout or subdir still ask, and say why", async () => {
  const run = fakeGit({
    a: { ahead: 3 },
    b: { status: " M f\n" },
    c: { fail: true },
    main: { main: true },
    sub: { prefix: "src/" },
  });
  const ask = async (c: string) =>
    decide(c, { worktrees: await worktreeFacts(c, {}, rules, run) });
  assert.match(
    defined((await ask("rm -rf a")).reason),
    /Worktree a: 3 unpushed commits/,
  );
  assert.match(
    defined((await ask("git worktree remove -f b")).reason),
    /Worktree b: dirty tree/,
  );
  assert.match(
    defined((await ask("rm -rf c")).reason),
    /Worktree c: git check failed/,
  );
  for (const c of ["rm -rf main", "rm -rf sub", "rm -rf nothere"])
    assert.equal((await ask(c)).action, "ask", c);
  const throwing = await worktreeFacts("rm -rf a", {}, rules, () => {
    throw new Error("boom");
  });
  assert.equal(decide("rm -rf a", { worktrees: throwing }).action, "ask");
});

void test("worktrees: squash-merged (merged PR, remote branch deleted) and clean is allowed", async () => {
  // `a`: a merged PR of its own name; `other`: a merged PR of another name; `kept`: an archive ref holds the tip
  const run = fakeSquash({
    a: { pr: "abc" },
    other: { pr: "", any: true },
    kept: { pr: "", archived: true },
  });
  for (const c of [
    "rm -rf a",
    "git worktree remove --force a",
    "git worktree remove --force other",
    "rm -rf kept",
  ])
    assert.equal(
      decide(c, { worktrees: await worktreeFacts(c, {}, rules, run) }).action,
      "allow",
      c,
    );
});

void test("worktrees: squash-merged but dirty, gh failing, no merged PR or commits after it still ask, and say why", async () => {
  const run = fakeSquash({
    d: { pr: "abc", status: " M f\n" },
    g: { pr: null },
    n: { pr: "" },
    l: { pr: "abc", inPr: false },
  });
  const ask = async (c: string) =>
    decide(c, { worktrees: await worktreeFacts(c, {}, rules, run) });
  assert.match(
    defined((await ask("rm -rf d")).reason),
    /Worktree d: 2 unpushed commits, dirty tree/,
  );
  assert.match(
    defined((await ask("rm -rf g")).reason),
    /Worktree g: 2 unpushed commits \(gh check failed\)/,
  );
  assert.match(
    defined((await ask("rm -rf n")).reason),
    /Worktree n: 2 unpushed commits \(no merged PR\)/,
  );
  assert.match(
    defined((await ask("rm -rf l")).reason),
    /Worktree l: 2 unpushed commits \(HEAD not in the merged PR\)/,
  );
});

void test("a for loop over plain words is expanded per word: clean worktrees and temp paths pass", async () => {
  const run = fakeGit({
    ".claude/worktrees/a": {},
    ".claude/worktrees/b": {},
    "/r/.claude/worktrees/a": {},
    "../../../.claude/worktrees/a": {},
  });
  for (const c of [
    "for w in a b; do git worktree remove --force .claude/worktrees/$w; done",
    'for w in a b; do\n  git worktree remove --force ".claude/worktrees/${w}"\ndone && git worktree prune',
    "for w in a b; do git worktree remove --force .claude/worktrees/$w && git branch -d fix/$w; done",
    "cd /r && for w in a; do git worktree remove -f .claude/worktrees/$w; done",
    "cd ../../.. && git worktree remove --force .claude/worktrees/a",
    "for d in /tmp/x /tmp/y; do rm -rf $d; done",
    'for d in x y; do rm -rf "$TMPDIR/$d"; done',
  ])
    assert.equal(
      decide(c, {
        env: { TMPDIR: "/var/folders/ab/T/" },
        worktrees: await worktreeFacts(c, {}, rules, run),
      }).action,
      "allow",
      c,
    );
});

void test("loops and cd that cannot be resolved statically, or a dirty worktree in the list, still ask", async () => {
  const run = fakeGit({
    ".claude/worktrees/a": {},
    ".claude/worktrees/b": { status: " M f\n" },
    a: {},
  });
  const ask = async (c: string) =>
    decide(c, { worktrees: await worktreeFacts(c, {}, rules, run) });
  assert.match(
    defined(
      (
        await ask(
          "for w in a b; do git worktree remove --force .claude/worktrees/$w; done",
        )
      ).reason,
    ),
    /Worktree \.claude\/worktrees\/b: dirty tree/,
  );
  for (const c of [
    "for w in .claude/worktrees/*; do git worktree remove --force $w; done",
    "for w in $(ls .claude/worktrees); do git worktree remove --force .claude/worktrees/$w; done",
    'for w in "a" b; do git worktree remove --force .claude/worktrees/$w; done',
    "for w in a; do git worktree remove --force .claude/worktrees/$u; done",
    "for w in a; do w=/; rm -rf $w; done",
    "for w in a; do for v in b; do rm -rf .claude/worktrees/$w; done; done",
    "for w in a; do read w; rm -rf .claude/worktrees/$w; done",
    'echo "for w in a; do x"; rm -rf /tmp/$w; echo "; done"',
    "git worktree remove --force .claude/worktrees/$w",
    "cd /elsewhere && git worktree remove --force a",
    'cd "$HOME" && git worktree remove --force a',
    "cd ~ && rm -rf a",
    "(cd /r; rm -rf x) && git worktree remove -f a",
    "false || cd /r; git worktree remove -f a",
  ])
    assert.equal((await ask(c)).action, "ask", c);
});

void test("a relative worktree target is resolved against git -C", async () => {
  const run = fakeGit({
    "/r/.claude/worktrees/a": {},
    "/r/.claude/worktrees/b": { status: " M f\n" },
  });
  const decideWith = async (c: string) =>
    decide(c, { worktrees: await worktreeFacts(c, {}, rules, run) });
  assert.deepEqual(
    removalTargets(
      "git -C /r worktree remove --force .claude/worktrees/a",
      rules,
    ),
    ["/r/.claude/worktrees/a"],
  );
  assert.deepEqual(
    removalTargets("cd /r && git -C sub -C x worktree remove -f y", rules),
    ["/r/sub/x/y"],
  );
  assert.equal(
    (await decideWith("git -C /r worktree remove --force .claude/worktrees/a"))
      .action,
    "allow",
  );
  assert.match(
    defined(
      (
        await decideWith(
          "git -C /r worktree remove --force .claude/worktrees/b",
        )
      ).reason,
    ),
    /dirty tree/,
  );
  assert.equal(
    (await decideWith('git -C "$R" worktree remove --force a')).action,
    "ask",
  );
});

void test("git branch -D asks unless the branch is pushed or in a merged PR", async () => {
  const run = fakeBranches({
    pushed: {},
    squashed: { ahead: 2, pr: "abc" },
    local: { ahead: 1, pr: "" },
    after: { ahead: 3, pr: "abc", inPr: false },
    renamed: { ahead: 2, pr: "", any: true },
    archived: { ahead: 1, pr: "", archived: true },
  });
  const decideWith = async (c: string) =>
    decide(c, { branches: await branchFacts(c, rules, run) });
  for (const c of [
    "git branch -D pushed",
    "git branch -D squashed pushed",
    "git -C /r branch --delete --force squashed",
    "git branch -df pushed",
    // a merged PR of another name holds the tip (a worker branch the driver merged into its own)
    "git branch -D renamed",
    // the tip sits under an archive ref on origin
    "git branch -D archived",
  ])
    assert.equal((await decideWith(c)).action, "allow", c);
  assert.match(
    defined((await decideWith("git branch -D local")).reason),
    /Branch local: 1 unpushed commit \(no merged PR\)/,
  );
  assert.match(
    defined((await decideWith("git branch -D pushed after")).reason),
    /Branch after: 3 unpushed commits \(tip not in the merged PR\)/,
  );
  for (const c of [
    "git branch -D gone",
    "git branch -D",
    "git branch -D $B",
    "git branch -d -f local",
  ])
    assert.equal((await decideWith(c)).action, "ask", c);
  for (const c of ["git branch -d x", "git branch -m a b", "git branch --list"])
    assert.equal(outcome(c), "allow", c);
  assert.deepEqual(branchTargets("cd /r && git -C sub branch -D a b", rules), [
    { dir: "/r/sub", name: "a" },
    { dir: "/r/sub", name: "b" },
  ]);
});

void test("ignored regenerable output is deleted without asking; anything else asks", async () => {
  const ignored = new Set([
    ".|node_modules",
    ".|.venv",
    ".|dist",
    "evals|results",
    "web|.next",
    "/r/app|build",
    ".|.env",
    ".|secrets",
  ]);
  const run = (argv: string[]) =>
    argv.includes("check-ignore") &&
    ignored.has(`${String(argv[2])}|${String(argv.at(-1))}`)
      ? ""
      : null;
  const decideWith = async (c: string) =>
    decide(c, { regenerable: await regenFacts(c, {}, rules, run) });
  for (const c of [
    "rm -rf node_modules",
    "rm -rf .venv dist/",
    "rm -rf evals/results",
    "cd web && rm -rf .next",
    "rm -rf /r/app/build /tmp/x",
    "Remove-Item -Recurse -Force node_modules",
    "find dist -delete",
  ])
    assert.equal((await decideWith(c)).action, "allow", c);
  for (const c of [
    "rm -rf build",
    "rm -rf node_modules src",
    "rm -rf results",
    "rm -rf .env",
    "rm -rf secrets",
    "rm -rf node_modules/*",
    "rm -rf ~/node_modules",
    'cd "$X" && rm -rf dist',
  ])
    assert.equal((await decideWith(c)).action, "ask", c);
  assert.equal(regenerableName("a/secret-build/dist"), false);
  assert.equal(regenerableName("pkg/.env.cache"), false);
  assert.equal(regenerableName("x/key.key"), false);
  assert.equal(regenerableName("plugins/p/evals/results/"), true);
});

void test("remote and container targets never get this machine's facts", async () => {
  const calls: string[][] = [];
  const run = (argv: string[]) => (calls.push(argv), "0\n");
  assert.deepEqual(
    await branchFacts("ssh h 'git branch -D x'", rules, run),
    {},
  );
  assert.deepEqual(
    await regenFacts("ssh h 'rm -rf /srv/node_modules'", {}, rules, run),
    {},
  );
  assert.deepEqual(
    await worktreeFacts("docker exec c rm -rf /srv/x", {}, rules, run),
    {},
  );
  assert.deepEqual(calls, []);
});

void test("cd ~, $HOME, git -C ~ and assigned variables are followed, by position (G04, G01)", async () => {
  const env = { HOME: "/Users/me", TMPDIR: "/var/folders/ab/xyz/T/" };
  const calls: string[][] = [];
  const run = (argv: string[]) => (
    calls.push(argv),
    argv.includes("rev-list") ? "0\n" : null
  );
  for (const c of [
    "cd ~/r && git branch -D b",
    "git -C ~/r branch -D b",
    "R=~/r; git -C $R branch -D b",
    "cd $HOME/r && git branch -D b",
    "export R=/Users/me/r && cd $R && git branch -D b",
  ]) {
    calls.length = 0;
    const branches = await branchFacts(c, rules, run, env);
    assert.deepEqual(Object.keys(branches), ["/Users/me/r|b"], c);
    assert.deepEqual(
      defined(calls[0]).slice(0, 3),
      ["git", "-C", "/Users/me/r"],
      c,
    );
    assert.equal(
      evaluateCommand({
        command: c,
        state: fresh(),
        host: calm,
        env,
        branches,
        rules,
      }).action,
      "allow",
      c,
    );
  }
  for (const c of [
    "cd ~other/r && git branch -D b",
    "cd $UNSET && git branch -D b",
    "R=$(pwd); git -C $R branch -D b",
    "R=/srv/r cmd && git -C $R branch -D b",
  ])
    assert.deepEqual(await branchFacts(c, rules, run, env), {}, c);
  assert.deepEqual(removalTargets("T=/tmp/x; T=~; rm -rf $T", rules, env), [
    "/Users/me",
  ]);
  assert.deepEqual(removalTargets("rm -rf $T; T=/tmp/x", rules, env), ["$T"]);
  assert.deepEqual(
    removalTargets("SP=/private/tmp/s; cd $SP && rm -rf a", rules, env),
    ["/private/tmp/s/a"],
  );
  assert.deepEqual(
    removalTargets("bash -c 'd=$(mktemp -d); rm -rf $d'", rules, env),
    ["/tmp/mktemp.placeholder"],
  );
});

void test("cd is followed up to the first branch, subshell or ||, and $PWD is the dir it reached (G23)", () => {
  const env = { HOME: "/Users/me", TMPDIR: "/var/folders/ab/xyz/T/" };
  const S = "/private/tmp/claude-501/p/s1/scratchpad";
  assert.deepEqual(
    removalTargets(
      `mkdir -p ${S}/r && cd ${S}/r && rm -rf repo && git clone -q x repo; cd repo && (make test | tail -15)`,
      rules,
      env,
    ),
    [`${S}/r/repo`],
  );
  assert.deepEqual(
    removalTargets(
      `cd ${S}/p && D=$PWD/data && rm -rf $D && for i in 1 2; do echo $i & done; wait`,
      rules,
      env,
    ),
    [`${S}/p/data`],
  );
  assert.deepEqual(
    removalTargets(`cd ${S} && rm -rf "$PWD/a" \${PWD}/b`, rules, env),
    [`${S}/a`, `${S}/b`],
  );
  for (const c of [
    `cd ${S}/p && D=$PWD/data && rm -rf $D`,
    `cd ${S}; rm -rf a; (make test)`,
  ])
    assert.equal(
      decide(c, { env: { ...env, dirs: new Set([S, `${S}/p`]) } }).action,
      "allow",
      c,
    );
  for (const c of [
    `cd ${S} || true; rm -rf build`,
    `cd ${S} || exit 1; rm -rf build`,
    `cd ${S} && if true; then :; fi; rm -rf build`,
    `(cd ${S}); rm -rf build`,
    `true || cd ${S}; rm -rf build`,
    `pushd ${S} && rm -rf build`,
    `cd ${S} && pushd /r && rm -rf build`,
    "D=$PWD/x; rm -rf $D",
    "cd ~/r && rm -rf $PWD",
    `cd ${S} && cd "$X" && rm -rf $PWD/a`,
  ])
    assert.notEqual(decide(c, { env }).action, "allow", c);
});

void test("a branch delete on another host never rides on a safe local one (G23)", async () => {
  const run = (argv: string[]) => (argv.includes("rev-list") ? "0\n" : null);
  const c = "git branch -D a; ssh h 'git branch -D x'";
  const d = decide(c, { branches: await branchFacts(c, rules, run) });
  assert.equal(d.action, "ask");
  assert.match(defined(d.reason), /x \(on another host\)/);
});
