import { riskyRe } from "./risky.mjs";
import {
  NO_TARGET,
  REMOTE_DIR,
  inDir,
  segments,
} from "../command/segments.mjs";
import { isTempPath } from "../command/temp-paths.mjs";
import { defined } from "../command/util.mjs";
import {
  refKey,
  refTargets,
  remoteDeleteKey,
  remoteDeleteTargets,
} from "./remote-refs.mjs";
import type {
  GuardRules,
  GuardEnv,
  RemovalEntry,
  BranchTarget,
  RunnerFn,
  SafeFact,
  GitRun,
  ShellRun,
} from "../types.mjs";

export const plainArgs = (rest: string) =>
  rest.split(/\s+/).filter((t) => t && !t.startsWith("-"));
function findRoots(rest: string) {
  const roots = [];
  for (const t of rest.split(/\s+/).filter(Boolean)) {
    if (/^[-(!\\]/.test(t)) break;
    roots.push(t);
  }
  return roots;
}

// Targets of every recursive delete (`rm -r`, `Remove-Item -Recurse`, `find -delete`, `git worktree remove --force`)
// in a command, as written, each in its directory. Quoted, $(...) or glob targets come through as-is and are judged
// unsafe later; a delete with no target (`xargs rm -rf`) yields NO_TARGET, so it never rides on a safe one. A find's
// targets are its start paths, before the first option or expression.
export const REMOVAL = new Set(["rm", "find", "worktree-rm"]);
export function removalEntries(
  command: string,
  rules: GuardRules,
  env: GuardEnv = {},
): RemovalEntry[] {
  const risky = (id: string) => riskyRe(rules.risky.find((r) => r.id === id));
  const removes = [...REMOVAL].map(risky);
  const entries = [];
  for (const { seg, dir, remote, resolve } of segments(command, env)) {
    if (!removes.some((re) => re.test(seg))) continue;
    const found = risky("find").test(seg)
      ? findRoots(/\bfind\b(.*)$/i.exec(seg)?.[1] ?? "")
      : plainArgs(
          /\b(?:rm|remove-item|ri|del|erase|rd|rmdir|worktree\s+remove)\b(.*)$/i.exec(
            seg,
          )?.[1] ?? "",
        );
    entries.push(
      ...(found.length ? found : [NO_TARGET]).map((t) => ({
        target: inDir(dir, resolve(t)),
        remote,
      })),
    );
  }
  return entries;
}
export const removalTargets = (
  command: string,
  rules: GuardRules,
  env?: GuardEnv,
): string[] => removalEntries(command, rules, env).map((e) => e.target);
// Targets on this machine: facts (git, gh) are never gathered for another host's or a container's paths.
const localTargets = (command: string, rules: GuardRules, env?: GuardEnv) =>
  removalEntries(command, rules, env)
    .filter((e) => !e.remote)
    .map((e) => e.target);

// Branches every `git branch -D` in a command deletes: { dir, name }, `dir` from `cd`/`git -C` ('' for the cwd). One
// on another host or in a container has dir REMOTE_DIR: no fact is gathered for it, so it never rides on a safe one.
export function branchTargets(
  command: string,
  rules: GuardRules,
  env: GuardEnv = {},
): BranchTarget[] {
  const re = riskyRe(rules.risky.find((r) => r.id === "branch-delete"));
  return segments(command, env)
    .filter(({ seg }) => re.test(seg))
    .flatMap(({ seg, dir, remote }) => {
      const names = plainArgs(/\bbranch\b(.*)$/.exec(seg)?.[1] ?? "");
      return (names.length ? names : [NO_TARGET]).map((name) => ({
        dir: remote ? REMOTE_DIR : dir,
        name,
      }));
    });
}

// Git facts for one removal target, through an injected `run(argv, cwd?) -> stdout | null` (null on failure or timeout).
// Undefined when the target is not the root of a linked worktree (the main checkout never qualifies).
// "Safe" = clean tree and either every commit on some remote ref (pushed, or merged into origin's default branch)
// or HEAD contained in the head of a merged PR of its branch (squash merge with the remote branch deleted).
export async function worktreeFact(
  path: string,
  run: RunnerFn,
): Promise<SafeFact | undefined> {
  const sh = (argv: string[], cwd?: string) =>
    Promise.resolve()
      .then(() => run(argv, cwd))
      .catch(() => null);
  const git = (...args: string[]) => sh(["git", "-C", path, ...args]);
  const rp = await git(
    "rev-parse",
    "--path-format=absolute",
    "--git-dir",
    "--git-common-dir",
    "--show-prefix",
    "--show-toplevel",
  );
  if (rp == null) return undefined;
  const [gitDir, commonDir, prefix = "", top] = rp.split(/\r?\n/);
  if (!gitDir || gitDir === commonDir || prefix !== "") return undefined;
  const [all, ahead, ignored] = await Promise.all([
    git("status", "--porcelain"),
    git("rev-list", "--count", "HEAD", "--not", "--remotes"),
    git("ls-files", "--others", "--ignored", "--exclude-standard", "-z"),
  ]);
  if (
    all == null ||
    ahead == null ||
    ignored == null ||
    !/^\d+\s*$/.test(ahead)
  )
    return { safe: false, why: "git check failed" };
  // Ignored files are normally regenerable, but a local secret (`.env`, `*.key`) exists nowhere else.
  // `status --ignored` folds an ignored directory into one line, so the files are listed one by one; a list over
  // the cap is not proven free of secrets.
  const status = all
    .split(/\r?\n/)
    .filter((l) => l && !l.startsWith("!!"))
    .join("\n");
  const files = ignored.split("\0").filter(Boolean);
  if (files.length > 20000)
    return { safe: false, why: "too many ignored files to check for secrets" };
  const secrets: string[] = [];
  for (const f of files) {
    if (!f.split("/").some((seg) => NEVER_REGEN.test(seg))) continue;
    secrets.push(f);
    if (secrets.length >= 3) break;
  }
  if (secrets.length)
    return {
      safe: false,
      why: `ignored secrets: ${secrets.slice(0, 3).join(", ")}`,
    };
  const n = Number(ahead);
  if (n && !status.trim()) {
    const held = await originHolds(
      git,
      sh,
      top ?? path,
      (await git("branch", "--show-current"))?.trim(),
    );
    if (held === true) return { safe: true, why: "" };
    return { safe: false, why: `${unpushed(n)} (${held})` };
  }
  const why = [n && unpushed(n), status.trim() && "dirty tree"].filter(Boolean);
  return { safe: !why.length, why: why.join(", ") };
}
const unpushed = (n: number) =>
  `${String(n)} unpushed commit${n > 1 ? "s" : ""}`;

// Origin holds the tip of `rev` when it sits in the head of a merged PR (of `branch` first, then of any name, found by
// searching the tip's sha) or under an archive ref. True, or why not. Any gh failure (missing, unauthenticated, offline,
// timeout) is a reason, so the delete asks.
async function originHolds(
  git: GitRun,
  sh: ShellRun,
  cwd: string,
  branch: string | undefined,
  rev = "HEAD",
) {
  const merged = await mergedPrHead(git, sh, cwd, branch, rev);
  if (merged === true) return true;
  if (merged === "git check failed") return merged;
  const tip = (await git("rev-parse", "--verify", `${rev}^{commit}`))?.trim();
  if (!tip) return "git check failed";
  return (await archiveHolds(git, tip)) || merged;
}

// True when the commit `tip` is an ancestor of `oid`; an `oid` not in this clone is fetched first.
export async function isAncestor(git: GitRun, tip: string, oid: string) {
  if ((await git("cat-file", "-e", `${oid}^{commit}`)) == null)
    await git("fetch", "--quiet", "origin", oid);
  return (await git("merge-base", "--is-ancestor", tip, oid)) != null;
}

// True when the tip is inside an archive ref of origin (`refs/archive/*`, where the sweep keeps unpushed work).
async function archiveHolds(git: GitRun, tip: string) {
  const listed = await git("ls-remote", "origin", "refs/archive/*");
  const oids = (listed ?? "")
    .split(/\r?\n/)
    .map((l) => l.split(/\s+/)[0] ?? "")
    .filter((o) => /^[0-9a-f]{40,64}$/.test(o))
    .slice(0, 20);
  for (const oid of oids) if (await isAncestor(git, tip, oid)) return true;
  return false;
}

// True when `rev` is contained in the head of a merged PR (gh, run in the repo at `cwd`), else why not. The PR of the
// same name is tried first; otherwise any merged PR into the default branch that holds the tip's sha.
async function mergedPrHead(
  git: GitRun,
  sh: ShellRun,
  cwd: string,
  branch: string | undefined,
  rev = "HEAD",
) {
  const label = rev === "HEAD" ? "HEAD" : "tip";
  const tip = (await git("rev-parse", "--verify", `${rev}^{commit}`))?.trim();
  if (!tip) return "git check failed";
  let named = false;
  if (branch) {
    const oid = await sh(
      [
        "gh",
        "pr",
        "list",
        "--head",
        branch,
        "--state",
        "merged",
        "--json",
        "headRefOid",
        "--limit",
        "1",
        "--jq",
        ".[0].headRefOid // empty",
      ],
      cwd,
    );
    if (oid == null) return "gh check failed";
    named = oid.trim() !== "";
    if (named && (await isAncestor(git, tip, oid.trim()))) return true;
  }
  const head = (
    await git("symbolic-ref", "--short", "refs/remotes/origin/HEAD")
  )?.trim();
  const stripped = head?.replace(/^origin\//, "");
  const def = stripped === undefined || stripped === "" ? "main" : stripped;
  const found = await sh(
    [
      "gh",
      "pr",
      "list",
      "--state",
      "merged",
      "--base",
      def,
      "--search",
      tip,
      "--json",
      "number,headRefOid",
      "--limit",
      "5",
      "--jq",
      ".[].headRefOid",
    ],
    cwd,
  );
  if (found == null) return "gh check failed";
  const oids = found.split(/\s+/).filter(Boolean);
  for (const oid of oids) if (await isAncestor(git, tip, oid)) return true;
  return named || oids.length
    ? `${label} not in the merged PR`
    : "no merged PR";
}

export const PLAIN_PATH = /^[\w./\\@+=:,-]+$/;
// Worktree facts for every non-temp removal target of a command, checked in parallel: { [target]: { safe, why } }.
export async function worktreeFacts(
  command: string,
  env: GuardEnv,
  rules: GuardRules,
  run: RunnerFn,
): Promise<Record<string, SafeFact | undefined>> {
  const targets = [...new Set(localTargets(command, rules, env))].filter(
    (t) => !isTempPath(t, env) && PLAIN_PATH.test(t),
  );
  const facts = await Promise.all(targets.map((t) => worktreeFact(t, run)));
  return Object.fromEntries(
    targets
      .map((t, i): [string, SafeFact | undefined] => [t, facts[i]])
      .filter(([, f]) => f),
  );
}

// Facts for one branch a `git branch -D` deletes, in the repo at `dir`: safe when every commit on it is on a remote
// ref, or its tip is in the head of a merged PR of that name (squash merge, remote branch deleted).
export async function branchFact(
  dir: string,
  name: string,
  run: RunnerFn,
): Promise<SafeFact> {
  if (!/^[\w./@+-]+$/.test(name) || name.startsWith("-"))
    return { safe: false, why: "branch name not plain" };
  const sh = (argv: string[], cwd?: string) =>
    Promise.resolve()
      .then(() => run(argv, cwd))
      .catch(() => null);
  const git = (...args: string[]) => sh(["git", "-C", dir || ".", ...args]);
  const ahead = await git("rev-list", "--count", name, "--not", "--remotes");
  if (ahead == null || !/^\d+\s*$/.test(ahead))
    return { safe: false, why: "git check failed" };
  const n = Number(ahead);
  if (!n) return { safe: true, why: "" };
  const top = (await git("rev-parse", "--show-toplevel"))?.trim();
  const held = top
    ? await originHolds(git, sh, top, name, name)
    : "git check failed";
  return held === true
    ? { safe: true, why: "" }
    : { safe: false, why: `${unpushed(n)} (${held})` };
}
export const branchKey = ({ dir, name }: BranchTarget) => `${dir}|${name}`;

// Branch facts for every `git branch -D` of a command, in parallel: { [dir|name]: { safe, why } }.
export async function branchFacts(
  command: string,
  rules: GuardRules,
  run: RunnerFn,
  env: GuardEnv = {},
): Promise<Record<string, SafeFact | undefined>> {
  const targets = [
    ...new Map(
      branchTargets(command, rules, env).map((b): [string, BranchTarget] => [
        branchKey(b),
        b,
      ]),
    ).values(),
  ].filter((b) => b.name !== NO_TARGET && PLAIN_PATH.test(b.dir || "."));
  const facts = await Promise.all(
    targets.map((b) => branchFact(b.dir, b.name, run)),
  );
  return Object.fromEntries(
    targets.map((b, i): [string, SafeFact | undefined] => [
      branchKey(b),
      facts[i],
    ]),
  );
}

// Build output and caches a tool regenerates. A delete of one passes when git ignores it (`git check-ignore`, so it
// is inside a repo and untracked): nothing there is lost that a build or install cannot make again. `results` only
// under `evals/` (`claude plugin eval` output). No glob, no secret-looking segment, ever.
const REGENERABLE = new Set([
  "node_modules",
  ".venv",
  "venv",
  "__pycache__",
  ".pytest_cache",
  ".mypy_cache",
  ".ruff_cache",
  ".terraform",
  "dist",
  "build",
  ".next",
  "target",
  "coverage",
  ".turbo",
  ".cache",
  ".wrangler",
  ".vitest-cache",
  ".vite",
  ".gradle",
  ".parcel-cache",
  ".svelte-kit",
  ".nuxt",
]);
const NEVER_REGEN = /^\.env|secret|\.key$/i;
export function regenerableName(target: string): boolean {
  const segs = target.replace(/\\/g, "/").replace(/\/+$/, "").split("/");
  const last = segs.at(-1);
  if (!PLAIN_PATH.test(target) || segs.some((s) => NEVER_REGEN.test(s)))
    return false;
  return (
    REGENERABLE.has(defined(last)) ||
    (last === "results" && segs.at(-2) === "evals")
  );
}

// { [target]: true } for every removal target that is a regenerable name git ignores.
export async function regenFacts(
  command: string,
  env: GuardEnv,
  rules: GuardRules,
  run: RunnerFn,
): Promise<Record<string, boolean | undefined>> {
  const targets = [...new Set(localTargets(command, rules, env))].filter(
    (t) => !isTempPath(t, env) && regenerableName(t),
  );
  const ignored = await Promise.all(
    targets.map((t) => {
      const p = t.replace(/\\/g, "/").replace(/\/+$/, "");
      const i = p.lastIndexOf("/");
      const argv = [
        "git",
        "-C",
        i < 0 ? "." : p.slice(0, i) || "/",
        "check-ignore",
        "-q",
        "--",
        p.slice(i + 1),
      ];
      return Promise.resolve()
        .then(() => run(argv))
        .then(
          (out) => out != null,
          () => false,
        );
    }),
  );
  return Object.fromEntries(
    targets.filter((t, i) => ignored[i]).map((t) => [t, true]),
  );
}

// A removal is exempt when it has targets and every one is a temp path, a safe worktree or regenerable output.
// A remote target (ssh, a container) passes only as a temp path: no fact about this machine applies to it.
export function safeRemoval(
  command: string,
  rules: GuardRules,
  env: GuardEnv,
  worktrees: Record<string, SafeFact | undefined>,
  regenerable: Record<string, boolean | undefined>,
) {
  const entries = removalEntries(command, rules, env);
  return (
    entries.length > 0 &&
    entries.every(
      ({ target: t, remote }) =>
        isTempPath(t, env) ||
        (!remote && (worktrees[t]?.safe === true || regenerable[t] === true)),
    )
  );
}

// A branch delete is exempt when every branch it names is safe (merged or pushed).
export function safeBranchDelete(
  command: string,
  rules: GuardRules,
  branches: Record<string, SafeFact | undefined>,
  env: GuardEnv,
) {
  const targets = branchTargets(command, rules, env);
  return (
    targets.length > 0 &&
    targets.every((b) => branches[branchKey(b)]?.safe === true)
  );
}

// A GitHub delete is exempt when every one in the command is a branch ref whose tip a merged PR holds.
export function safeRefDelete(
  command: string,
  rules: GuardRules,
  refs: Record<string, SafeFact | undefined>,
  env: GuardEnv,
) {
  const targets = refTargets(command, rules, env);
  return (
    targets.length > 0 &&
    targets.every((r) => refs[refKey(defined(r))]?.safe === true)
  );
}

// A remote branch delete is exempt when every branch it names is stale (a merged PR holds it, or closed and idle).
export function safeRemoteDelete(
  command: string,
  rules: GuardRules,
  facts: Record<string, SafeFact | undefined>,
  env: GuardEnv,
) {
  const targets = remoteDeleteTargets(command, rules, env);
  return (
    targets.length > 0 &&
    targets.every((t) => facts[remoteDeleteKey(t)]?.safe === true)
  );
}
