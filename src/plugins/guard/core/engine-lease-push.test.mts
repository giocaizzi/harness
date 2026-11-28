import assert from "node:assert/strict";
import { test } from "node:test";
import { evaluateCommand, pushFacts } from "./engine.mjs";
import { rules } from "./rules.mjs";
import type { CommandEvaluationInput } from "./types.mjs";

function defined<T>(value: T | undefined | null): T {
  if (value === undefined || value === null)
    throw new Error("Missing expected value");
  return value;
}

const fresh = () => ({ reminded: new Set<string>() });
const calm = { load1: 2, freeGb: 100 };

// Fake git for a bare lease push: the current branch, its upstream and origin/HEAD (null: the call fails).
interface PushFixture {
  branch?: string | null;
  head?: string | null;
  upstream?: string | null;
}
const fakePush = (f: PushFixture) => (argv: string[]) => {
  const key = argv.includes("@{u}")
    ? "upstream"
    : argv.includes("symbolic-ref")
      ? "head"
      : "branch";
  const v = f[key];
  return v == null ? null : `${v}\n`;
};

const decide = (command: string, facts: Partial<CommandEvaluationInput> = {}) =>
  evaluateCommand({ command, state: fresh(), host: calm, rules, ...facts });

void test("a lease push: head and @ are the current branch, an earlier step that can move HEAD or push config asks (G17 round 5)", async () => {
  const decide = async (c: string, f: PushFixture) => {
    const state = fresh();
    const pushes = await pushFacts(c, rules, fakePush(f));
    // a commit is denied once, to remind of the skill: the second look is the answer
    evaluateCommand({ command: c, state, host: calm, pushes, rules });
    return evaluateCommand({ command: c, state, host: calm, pushes, rules });
  };
  const onMain = { branch: "main" };
  const onFeat = { branch: "feat/x" };
  for (const c of [
    "git push --force-with-lease origin head",
    "git push --force-with-lease origin Head",
    "git push --force-with-lease origin @",
  ]) {
    assert.equal((await decide(c, onMain)).action, "ask", c);
    assert.equal((await decide(c, onFeat)).action, "allow", c);
  }
  // an earlier step may have moved HEAD or the push config after the facts were read
  for (const c of [
    "git checkout main && git push --force-with-lease",
    "git switch main; git push --force-with-lease origin HEAD",
    "git rebase origin/main main && git push --force-with-lease",
    "gh pr checkout 7 && git push --force-with-lease",
    "echo hi && git push --force-with-lease",
    "git config push.default matching && git push --force-with-lease",
    "git config remote.origin.push refs/heads/feat/x:refs/heads/main && git push --force-with-lease origin feat/x",
    "git symbolic-ref HEAD refs/heads/main && git push --force-with-lease origin feat/x",
  ])
    assert.equal((await decide(c, onFeat)).action, "ask", c);
  for (const c of [
    "git rebase origin/main && git push --force-with-lease",
    "git fetch && git push --force-with-lease",
    "git status && git log -1 && git diff && git push --force-with-lease",
    "git pull --ff-only && git push --force-with-lease",
    "git pull && git push --force-with-lease",
    "git add -A && git commit -m 'chore: x' && git push --force-with-lease",
    "cd /r && git push --force-with-lease",
    "git checkout main && git push --force-with-lease origin feat/x",
  ])
    assert.equal((await decide(c, onFeat)).action, "allow", c);
  // the ask names the lease push for every current-branch form
  for (const c of [
    "git push --force-w",
    "git push --force-w origin HEAD",
    "git push --force-with-lease origin head",
    "git push --force-with-lease origin @",
    "git push --force-with-lease -u origin",
  ])
    assert.match(
      defined((await decide(c, onMain)).reason),
      /Lease-pushes the current branch/,
      c,
    );
});
