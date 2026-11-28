import assert from "node:assert/strict";
import { test } from "node:test";
import { evaluateCommand, refFacts, remoteDeleteFacts } from "./engine.mjs";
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

// Fake gh and git for remote branch deletes (`gh api` and `git push --delete`): per branch name, its PRs as the lookup
// returns them, whether an open PR is based on it, and the remote tip.
interface RefFixture {
  base?: boolean;
  prs?: {
    state: string;
    headRefOid: string;
    closedAt?: string;
    pushed?: string;
  }[];
  tip?: string;
}
const DAY_MS = 86_400_000;
const daysAgo = (n: number) => new Date(Date.now() - n * DAY_MS).toISOString();
const fakeRefs =
  (
    refs: Record<string, RefFixture | undefined>,
    calls: [string[], string | undefined][] = [],
    fail = false,
  ) =>
  (argv: string[], cwd?: string) => {
    calls.push([argv, cwd]);
    if (argv[0] === "git") {
      if (argv.includes("ls-remote")) {
        const tip = refs[argv.at(-1)?.replace("refs/heads/", "") ?? ""]?.tip;
        return tip ? `${tip}\trefs/heads/x\n` : null;
      }
      return null;
    }
    if (argv[0] !== "gh") return null;
    if (argv[1] === "pr") {
      if (fail) return null;
      const head = argv.indexOf("--head");
      if (head >= 0)
        return JSON.stringify(refs[argv[head + 1] ?? ""]?.prs ?? []);
      const based = refs[argv[argv.indexOf("--base") + 1] ?? ""]?.base;
      return based ? "9\n" : "";
    }
    const name = /git\/ref\/heads\/(.+)$/.exec(argv[2] ?? "")?.[1];
    const tip = refs[name ?? ""]?.tip;
    return tip != null ? `${tip}\n` : null;
  };

const merged = (oid: string) => ({ state: "MERGED", headRefOid: oid });
const closed = (oid: string, days: number, pushedDays = days) => ({
  state: "CLOSED",
  headRefOid: oid,
  closedAt: daysAgo(days),
  pushed: daysAgo(pushedDays),
});

void test("a remote branch delete passes only when the branch is stale; anything else asks (G23)", async () => {
  const run = fakeRefs({
    "feat/x": { prs: [merged("abc")], tip: "abc" },
    after: { prs: [merged("abc")], tip: "def" },
    open: { prs: [{ state: "OPEN", headRefOid: "abc" }], tip: "abc" },
    lower: { prs: [merged("abc")], tip: "abc", base: true },
    idle: { prs: [closed("abc", 8)], tip: "abc" },
    recent: { prs: [closed("abc", 3)], tip: "abc" },
    pushedLate: { prs: [closed("abc", 8, 2)], tip: "abc" },
    moved: { prs: [closed("abc", 8)], tip: "def" },
    nopr: { prs: [], tip: "abc" },
    gone: { prs: [merged("abc")] },
  });
  const apiWith = async (c: string) =>
    decide(c, { refs: await refFacts(c, rules, run) });
  const pushWith = async (c: string) =>
    decide(c, { remoteDeletes: await remoteDeleteFacts(c, rules, run) });
  for (const c of [
    "gh api -X DELETE repos/o/r/git/refs/heads/feat/x",
    "gh api --method DELETE /repos/o/r/git/refs/heads/feat/x",
    'gh api -X=DELETE "repos/o/r/git/refs/heads/feat/x" --silent',
    "gh api repos/o/r/git/refs/heads/feat/x -X DELETE",
    "gh api -X DELETE repos/{owner}/{repo}/git/refs/heads/feat/x",
    "gh api -X DELETE repos/o/r/git/refs/heads/idle",
    'gh api -X DELETE -H "Accept: application/vnd.github+json" repos/o/r/git/refs/heads/feat/x',
    "gh api --silent -XDELETE -- repos/o/r/git/refs/heads/feat/x",
  ])
    assert.equal((await apiWith(c)).action, "allow", c);
  for (const c of [
    "git push origin --delete feat/x",
    "git push origin :feat/x",
    "git push origin --delete refs/heads/feat/x",
    "git push -d origin feat/x idle",
    "git -C /r push origin --delete idle",
  ])
    assert.equal((await pushWith(c)).action, "allow", c);
  for (const [name, why] of [
    ["after", /not stale/],
    ["open", /head of open PR #undefined|head of open PR/],
    ["lower", /base of open PR #9/],
    ["recent", /not stale \(open PR, or closed under 7 idle days\)/],
    ["pushedLate", /not stale/],
    ["moved", /not stale/],
    ["nopr", /not stale/],
    ["gone", /gh check failed/],
  ] as const) {
    const push = await pushWith(`git push origin --delete ${name}`);
    assert.equal(push.action, "ask", name);
    assert.match(defined(push.reason), why, name);
    assert.equal(
      (await apiWith(`gh api -X DELETE repos/o/r/git/refs/heads/${name}`))
        .action,
      "ask",
      name,
    );
  }
  for (const c of [
    "git push origin --delete main",
    "git push origin --delete master",
    "git push origin :main",
    "git push origin --delete refs/archive/feat/x/20260101-abc",
    "git push origin --delete refs/tags/v1",
    "git push origin --delete feat/x main",
    "git push --mirror",
    "git push --prune origin",
    "git push origin --delete $B",
    "git push --delete",
    "ssh h 'git push origin --delete feat/x'",
    "gh api -X DELETE repos/o/r/git/refs/heads/main",
    "gh api -X DELETE repos/o/r/git/refs/heads/master",
    "gh api -X DELETE repos/o/r/git/refs/tags/v1.0.0",
    "gh api -X DELETE repos/o/r/git/refs/heads/$B",
    "gh api -X DELETE repos/o/r",
    "gh api -X DELETE repos/o/r/git/refs/heads/feat/x && gh repo delete o/other --yes",
    "ssh h 'gh api -X DELETE repos/o/r/git/refs/heads/feat/x'",
    "gh api -X DELETE repos/o/r --template repos/o/r/git/refs/heads/feat/x",
    "gh api -X DELETE repos/o/r/git/refs/tags/v1.0.0 -t repos/o/r/git/refs/heads/feat/x",
    "gh api -X DELETE repos/o/r/releases/1 --jq repos/o/r/git/refs/heads/feat/x",
    "GH_REPO=o/other gh api -X DELETE repos/{owner}/{repo}/git/refs/heads/feat/x",
    "export GH_REPO=o/other; gh api -X DELETE repos/{owner}/{repo}/git/refs/heads/feat/x",
    "env GH_HOST=ghe.corp gh api -X DELETE repos/o/r/git/refs/heads/feat/x",
    "GH_HOST=ghe.corp gh api -X DELETE repos/o/r/git/refs/heads/feat/x",
    "gh api --hostname ghe.corp -X DELETE repos/o/r/git/refs/heads/feat/x",
    "gh api --hostname=ghe.corp -X DELETE repos/o/r/git/refs/heads/feat/x",
  ]) {
    const d = decide(c, {
      refs: await refFacts(c, rules, run),
      remoteDeletes: await remoteDeleteFacts(c, rules, run),
    });
    assert.equal(d.action, "ask", c);
  }
  const archive = await pushWith(
    "git push origin --delete refs/archive/feat/x/20260101-abc",
  );
  assert.match(defined(archive.reason), /an archive ref/);
  assert.equal(
    decide("git push origin --delete feat/x", {
      remoteDeletes: await remoteDeleteFacts(
        "git push origin --delete feat/x",
        rules,
        fakeRefs({}, [], true),
      ),
    }).action,
    "ask",
  );
  const calls: [string[], string | undefined][] = [];
  await refFacts(
    "cd /r && gh api -X DELETE repos/{owner}/{repo}/git/refs/heads/feat/x",
    rules,
    fakeRefs({}, defined(calls)),
  );
  assert.deepEqual(
    calls.map(([argv, cwd]) => [defined(argv).slice(0, 3).join(" "), cwd]),
    [
      ["gh pr list", "/r"],
      ["gh pr list", "/r"],
      ["gh api repos/{owner}/{repo}/git/ref/heads/feat/x", "/r"],
    ],
  );
  calls.length = 0;
  await refFacts(
    "gh api -X DELETE repos/o/r/git/refs/heads/feat/x",
    rules,
    fakeRefs({}, defined(calls)),
  );
  assert.ok(
    defined(calls[0])[0].includes("-R") && defined(calls[0])[0].includes("o/r"),
    "a literal repo is passed to gh pr list",
  );
});
