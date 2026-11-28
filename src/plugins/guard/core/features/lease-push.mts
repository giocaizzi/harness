import { defined } from "../command/util.mjs";
import { GIT_VALUE } from "./titles.mjs";
import { REMOTE_DIR, segments } from "../command/segments.mjs";
import { PLAIN_PATH } from "./deletes.mjs";
import type {
  ShellWord,
  GuardRules,
  GuardEnv,
  RunnerFn,
  PushFact,
} from "../types.mjs";
import { commandWords } from "../shell.mjs";

// `--force-with-lease` or any unique abbreviation git accepts (`--force-w`), with or without `=value`.
const isLease = (a: string) => {
  const name = a.split("=")[0] ?? "";
  return name.length >= 9 && "--force-with-lease".startsWith(name);
};
// Push options a lease push may carry and still pass without facts, spelled exactly (git accepts abbreviations and
// short clusters, which this list does not): anything else asks.
const SAFE_PUSH_OPTS = new Set([
  "-u",
  "--set-upstream",
  "-q",
  "--quiet",
  "-v",
  "--verbose",
  "--verify",
  "--atomic",
  "--porcelain",
  "--progress",
  "--no-progress",
  "-n",
  "--dry-run",
  "--follow-tags",
  "--force-if-includes",
]);
const STATIC_REF = /^[A-Za-z0-9._/-]+(:[A-Za-z0-9._/-]+)?$/;
const PROTECTED_DST = new Set(["main", "master", "HEAD", "@"]);
// A word that is the same whatever the shell does with it.
const isStatic = (w: ShellWord) => w.substs.length === 0 && !/[$`]/.test(w.raw);

// What a lease push step needs: "feature" (passes), "current" (the branch git pushes decides) or "ask". An allow-list,
// failing closed: only the forms below are understood, and every other one asks.
function leaseKind(all: ShellWord[], k: number): "feature" | "current" | "ask" {
  const args = all.slice(k + 1);
  const options = args.filter((a) => a.val.startsWith("-"));
  if (
    !options.every((o) => SAFE_PUSH_OPTS.has(o.val) || isLease(o.val)) ||
    options.some((o) => o.val === "--" || o.val === "-")
  )
    return "ask";
  const positional = args.filter((a) => !a.val.startsWith("-"));
  const [remote, ...refs] = positional;
  if (remote && (!isStatic(remote) || !/^[A-Za-z0-9._-]+$/.test(remote.val)))
    return "ask";
  let current = refs.length === 0;
  for (const ref of refs) {
    if (!isStatic(ref)) return "ask";
    // `head` is HEAD on a case-insensitive filesystem
    if (/^(?:head|@)$/i.test(ref.val)) {
      current = true;
      continue;
    }
    if (!STATIC_REF.test(ref.val)) return "ask";
    const [src = "", dst] = ref.val.split(":");
    const name = (dst ?? src).replace(/^(?:refs\/)?heads\//, "");
    if (PROTECTED_DST.has(name)) return "ask";
  }
  return current ? "current" : "feature";
}

// A git step's subcommand and whether its global options are plain (only `-C <static dir>`, `--no-pager`, `-P`).
function gitStep(all: ShellWord[]) {
  let k = 1;
  let plain = true;
  while (all[k]?.val.startsWith("-")) {
    const opt = defined(all[k]).val;
    if (opt === "-C" && all[k + 1] && isStatic(defined(all[k + 1]))) k += 2;
    else {
      if (opt !== "--no-pager" && opt !== "-P") plain = false;
      k += GIT_VALUE.has(opt) ? 2 : 1;
    }
  }
  return { k, plain, sub: all[k]?.val };
}

// A step before a lease push in the same command runs after the facts were read, so one that can move HEAD or change
// the push config makes them stale. Only these cannot (an allow-list; every other step, a non-git one too, counts):
// fetch, status, log, diff, add, commit, `pull` or `pull --ff-only`, and `rebase <one static upstream>`.
const READ_ONLY_GIT = new Set([
  "fetch",
  "status",
  "log",
  "diff",
  "add",
  "commit",
]);
function movesHead(all: ShellWord[]) {
  if (all.length === 0) return false;
  if (all[0]?.val !== "git") return true;
  const { k, plain, sub } = gitStep(all);
  if (!plain || sub === undefined) return true;
  if (READ_ONLY_GIT.has(sub)) return false;
  const rest = all.slice(k + 1);
  if (sub === "pull")
    return !(
      rest.length === 0 ||
      (rest.length === 1 && rest[0]?.val === "--ff-only")
    );
  if (sub === "rebase") {
    const one = rest[0];
    return !(
      rest.length === 1 &&
      one &&
      isStatic(one) &&
      !one.val.startsWith("-")
    );
  }
  return true;
}
function changesConfig(all: ShellWord[]) {
  if (all[0]?.val !== "git") return false;
  const sub = gitStep(all).sub;
  return sub === "config" || sub === "symbolic-ref";
}

// Every `git push --force-with-lease` step of a command with what it needs, as the facts to read are keyed: a push that
// leaseKind calls "current" (no refspec, or HEAD, head or @) has its step's dir, or REMOTE_DIR on another host or in a
// container; one it calls "ask" has REMOTE_DIR, where no fact is gathered, so it asks; a "feature" push has none.
// git's global options other than `-C <static dir>`, `--no-pager` and `-P`, and any GIT_* variable, HOME or
// XDG_CONFIG_HOME assigned anywhere in the command (they change what git pushes) make a push ask. So does an earlier
// step that is `git config` or `git symbolic-ref` (any lease push), or one that movesHead (a "current" push, "stale").
function leaseSteps(command: string, rules: GuardRules, env: GuardEnv = {}) {
  if (!rules.risky.some((r) => r.id === "force")) return [];
  const envSet =
    /(?<![A-Za-z0-9_])(?:GIT_[A-Za-z0-9_]*|HOME|XDG_CONFIG_HOME)=/.test(
      command,
    );
  const steps = segments(command, env);
  return steps.flatMap(({ words, dir, remote }, i) => {
    const all = commandWords(words);
    if (all[0]?.val !== "git") return [];
    const { k, plain, sub } = gitStep(all);
    if (sub !== "push") return [];
    if (!all.slice(k + 1).some((a) => isLease(a.val))) return [];
    let kind: ReturnType<typeof leaseKind> | "stale" =
      plain && !envSet ? leaseKind(all, k) : "ask";
    const before = steps.slice(0, i).map((s) => commandWords(s.words));
    if (before.some(changesConfig)) kind = "ask";
    if (kind === "current" && before.some(movesHead)) kind = "stale";
    const target =
      kind === "ask" || kind === "stale"
        ? REMOTE_DIR
        : kind === "feature"
          ? undefined
          : remote
            ? REMOTE_DIR
            : dir;
    return [{ kind, target }];
  });
}
export function leaseTargets(
  command: string,
  rules: GuardRules,
  env: GuardEnv = {},
) {
  return leaseSteps(command, rules, env).flatMap((s) =>
    s.target === undefined ? [] : [s.target],
  );
}
// True when a lease push of the command pushes the current branch, whatever else makes it ask.
export const leaseCurrent = (
  command: string,
  rules: GuardRules,
  env: GuardEnv = {},
) =>
  leaseSteps(command, rules, env).some(
    (s) => s.kind === "current" || s.kind === "stale",
  );

// Push facts for every bare lease push of a command, in parallel: { [dir]: { branch, upstream, head } }. A call that
// fails or prints nothing leaves that field null.
export async function pushFacts(
  command: string,
  rules: GuardRules,
  run: RunnerFn,
  env: GuardEnv = {},
): Promise<Record<string, PushFact | undefined>> {
  const dirs = [...new Set(leaseTargets(command, rules, env))].filter(
    (d) => d !== REMOTE_DIR && PLAIN_PATH.test(d || "."),
  );
  const read = (dir: string, ...args: string[]) =>
    Promise.resolve()
      .then(() => run(["git", "-C", dir || ".", ...args]))
      .catch(() => null)
      .then((out) => {
        const text = out?.trim() ?? "";
        return text === "" ? null : text;
      });
  const facts = await Promise.all(
    dirs.map(async (dir): Promise<PushFact> => {
      const [branch, upstream, head] = await Promise.all([
        read(dir, "rev-parse", "--abbrev-ref", "HEAD").then(
          (b) => b?.replace(/^heads\//, "") ?? null,
        ),
        read(dir, "rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"),
        read(dir, "symbolic-ref", "--short", "refs/remotes/origin/HEAD"),
      ]);
      return { branch, upstream, head };
    }),
  );
  return Object.fromEntries(
    dirs.map((d, i): [string, PushFact | undefined] => [d, facts[i]]),
  );
}

// A bare lease push is protected when it cannot be shown to leave main, master and the default branch alone: no
// facts, a detached or unreadable current branch, or the current branch or its upstream is one of them. A missing
// upstream or origin/HEAD is normal (a new branch, a clone without it) and does not count.
const stripRemote = (ref: string) => ref.replace(/^[^/]+\//, "");
export function leaseProtected(fact: PushFact | undefined) {
  if (!fact?.branch || fact.branch === "HEAD") return true;
  const def = fact.head ? stripRemote(fact.head) : null;
  return [fact.branch, fact.upstream ? stripRemote(fact.upstream) : null].some(
    (n) => n !== null && (n === "main" || n === "master" || n === def),
  );
}
