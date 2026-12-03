import { defined } from "../command/util.mjs";
import { analysis } from "../command/analysis.mjs";
import {
  DECLARE_WORDS,
  NO_TARGET,
  REMOTE_DIR,
  segments,
} from "../command/segments.mjs";
import { riskyRe } from "./risky.mjs";
import { PLAIN_PATH, isAncestor, plainArgs } from "./deletes.mjs";
import type {
  ShellWord,
  GuardRules,
  GuardEnv,
  RefTarget,
  RemoteDeleteTarget,
  RunnerFn,
  SafeFact,
} from "../types.mjs";
import { commandWords, reservedEnd, units } from "../shell.mjs";

// Branch refs every `gh api -X DELETE …/git/refs/heads/<b>` deletes: { dir, repo, name }, `repo` null for gh's
// `{owner}/{repo}` placeholder, which gh fills from the repo in `dir`. The endpoint is gh's first operand, read from
// the words with every option's value skipped (a `--jq` or `--template` value naming a ref is not the endpoint). Any
// other GitHub delete (a repo, a tag, a release), another host's (`--hostname`, GH_HOST) or another repo's (GH_REPO
// set in the command) has no name, so it never rides on a safe ref.
const GH_API_VALUE = new Set([
  "-X",
  "--method",
  "-H",
  "--header",
  "-f",
  "--raw-field",
  "-F",
  "--field",
  "-q",
  "--jq",
  "-t",
  "--template",
  "--input",
  "-p",
  "--preview",
  "--cache",
  "--hostname",
]);
const REF_ENDPOINT =
  /^\/?repos\/([\w.-]+\/[\w.-]+|\{owner\}\/\{repo\})\/git\/refs\/heads\/(\S+)$/;
function refEndpoint(words: ShellWord[]) {
  const vals = commandWords(words).map((w) => w.val);
  if (vals[0] !== "gh" || vals[1] !== "api") return null;
  let endpoint = null;
  for (let k = 2; k < vals.length; k++) {
    const v = vals[k];
    if (v === "--") {
      endpoint ??= vals[k + 1] ?? null;
      break;
    }
    if (/^--hostname(?:=|$)/.test(defined(v))) return null;
    if (GH_API_VALUE.has(defined(v))) k++;
    else if (!defined(v).startsWith("-")) endpoint ??= v;
  }
  return endpoint && REF_ENDPOINT.exec(endpoint);
}
// A variable a command sets anywhere (prefix, export, env, a plain assignment), at any level on this machine, also
// past reserved words (`{ GH_REPO=o/r gh …; }`, `then export GH_REPO=o/r`).
const setsVariable = (command: string, re: RegExp) =>
  units(analysis(command)).some(
    ({ cmd, remote }) =>
      !remote &&
      cmd.words.some(
        (w, i, ws) =>
          re.test(w.val) &&
          ws
            .slice(reservedEnd(ws), i)
            .every(
              (x) => /^[A-Za-z_]\w*=/.test(x.val) || DECLARE_WORDS.test(x.val),
            ),
      ),
  );
export function refTargets(
  command: string,
  rules: GuardRules,
  env: GuardEnv = {},
): RefTarget[] {
  const re = riskyRe(rules.risky.find((r) => r.id === "gh-delete"));
  const elsewhere = setsVariable(command, /^GH_(?:REPO|HOST)=/);
  return segments(command, env)
    .filter(({ seg }) => re.test(seg))
    .map(({ words, dir, remote }) => {
      const m = !remote && !elsewhere && refEndpoint(words);
      return m
        ? {
            dir,
            repo: defined(m[1]).startsWith("{") ? null : defined(m[1]),
            name: defined(m[2]),
          }
        : { dir: remote ? REMOTE_DIR : dir, repo: null, name: NO_TARGET };
    });
}
export const refKey = ({ dir, repo, name }: RefTarget) =>
  `${dir}|${repo ?? ""}|${name}`;

// Remote branches go only when stale (github-pull-requests, Branch lifecycle): landed through a merged PR, or closed
// unmerged and idle STALE_DAYS. An open PR's head or base, the default branch and an archive ref never are.
const STALE_DAYS = 7;
const DAY_MS = 86_400_000;
const PR_FIELDS =
  "[.[]|{number,state,headRefOid,closedAt,pushed:(.commits|last|.committedDate)}]";
interface BranchPr {
  closedAt?: string | null;
  headRefOid?: string;
  number?: number;
  pushed?: string | null;
  state?: string;
}
function parsePrs(text: string): BranchPr[] | null {
  try {
    const parsed: unknown = JSON.parse(text);
    return Array.isArray(parsed)
      ? parsed.filter((p): p is BranchPr => typeof p === "object" && p !== null)
      : null;
  } catch {
    return null;
  }
}
const idleDays = (iso: string | null | undefined, now: number) => {
  const t = iso ? Date.parse(iso) : NaN;
  return Number.isNaN(t) ? 0 : (now - t) / DAY_MS;
};

// Facts for one remote branch a command deletes: `gh api -X DELETE …/git/refs/heads/<b>` (the tip comes from the
// API) and `git push <remote> --delete <b>` (from `git ls-remote`) share this one function. Safe when a merged PR's
// head holds the remote tip, or a PR for it closed unmerged with its last push and closing both STALE_DAYS old.
export async function remoteDeleteFact(
  { dir, repo, name, remote }: RemoteDeleteTarget,
  run: RunnerFn,
  now: () => number = Date.now,
): Promise<SafeFact> {
  if (name.startsWith("refs/archive/"))
    return { safe: false, why: "an archive ref" };
  if (!/^[\w./@+-]+$/.test(name) || name.startsWith("-"))
    return { safe: false, why: "branch name not plain" };
  if (name.startsWith("refs/")) return { safe: false, why: "not a branch ref" };
  if (/^(?:main|master)$/.test(name))
    return { safe: false, why: "the default branch" };
  const sh = (argv: string[]) =>
    Promise.resolve()
      .then(() => run(argv, dir || undefined))
      .catch(() => null);
  const gh = repo ? ["-R", repo] : [];
  const [prText, base, tipText] = await Promise.all([
    sh([
      "gh",
      "pr",
      "list",
      ...gh,
      "--head",
      name,
      "--state",
      "all",
      "--json",
      "number,state,headRefOid,closedAt,commits",
      "--limit",
      "20",
      "--jq",
      PR_FIELDS,
    ]),
    sh([
      "gh",
      "pr",
      "list",
      ...gh,
      "--base",
      name,
      "--state",
      "open",
      "--json",
      "number",
      "--limit",
      "1",
      "--jq",
      ".[0].number // empty",
    ]),
    remote === undefined
      ? sh([
          "gh",
          "api",
          `repos/${repo ?? "{owner}/{repo}"}/git/ref/heads/${name}`,
          "--jq",
          ".object.sha",
        ])
      : sh(["git", "ls-remote", remote, `refs/heads/${name}`]).then(
          (out) => out?.trim().split(/\s+/)[0] ?? null,
        ),
  ]);
  if (prText == null || base == null || tipText == null)
    return { safe: false, why: "gh check failed" };
  const prs = parsePrs(prText);
  if (!prs) return { safe: false, why: "gh check failed" };
  const open = prs.find((p) => p.state === "OPEN");
  if (open)
    return { safe: false, why: `head of open PR #${String(open.number)}` };
  if (base.trim())
    return { safe: false, why: `base of open PR #${base.trim()}` };
  const tip = tipText.trim();
  if (!tip) return { safe: false, why: "no such branch on the remote" };
  for (const p of prs) {
    if (!p.headRefOid) continue;
    if (p.state === "MERGED") {
      const git = (...args: string[]) => sh(["git", "-C", dir || ".", ...args]);
      if (p.headRefOid === tip || (await isAncestor(git, tip, p.headRefOid)))
        return { safe: true, why: "" };
    } else if (
      p.state === "CLOSED" &&
      p.headRefOid === tip &&
      p.pushed &&
      idleDays(p.closedAt, now()) >= STALE_DAYS &&
      idleDays(p.pushed, now()) >= STALE_DAYS
    )
      return { safe: true, why: "" };
  }
  return {
    safe: false,
    why: "not stale (open PR, or closed under 7 idle days)",
  };
}

// The branch ref a `gh api` DELETE removes (see remoteDeleteFact).
export const refFact = (
  { dir, repo, name }: RefTarget,
  run: RunnerFn,
  now?: () => number,
): Promise<SafeFact> => remoteDeleteFact({ dir, repo, name }, run, now);

// Ref facts for every branch ref a command deletes through `gh api`, in parallel: { [dir|repo|name]: { safe, why } }.
export async function refFacts(
  command: string,
  rules: GuardRules,
  run: RunnerFn,
  env: GuardEnv = {},
): Promise<Record<string, SafeFact | undefined>> {
  const targets = [
    ...new Map(
      refTargets(command, rules, env).map((r): [string, RefTarget] => [
        refKey(defined(r)),
        r,
      ]),
    ).values(),
  ].filter((r) => r.name !== NO_TARGET && PLAIN_PATH.test(r.dir || "."));
  const facts = await Promise.all(targets.map((r) => refFact(r, run)));
  return Object.fromEntries(
    targets.map((r, i): [string, SafeFact | undefined] => [
      refKey(r),
      facts[i],
    ]),
  );
}

// Remote branches every `git push <remote> --delete <b>` (or `:<b>` refspec) deletes: { dir, remote, name }, `name`
// without `refs/heads/`. `--mirror`, `--prune`, a push with no remote operand, another host's or a container's push
// has no name, so it never rides on a safe one.
export const remoteDeleteKey = ({ dir, remote, name }: RemoteDeleteTarget) =>
  `${dir}|${remote ?? ""}|${name}`;
export function remoteDeleteTargets(
  command: string,
  rules: GuardRules,
  env: GuardEnv = {},
): RemoteDeleteTarget[] {
  const re = riskyRe(rules.risky.find((r) => r.id === "push-delete"));
  return segments(command, env)
    .filter(({ seg }) => re.test(seg))
    .flatMap(({ seg, dir, remote }) => {
      const rest = /\bpush\b(.*)$/i.exec(seg)?.[1] ?? "";
      const opts = rest.split(/\s+/).filter((t) => t.startsWith("-"));
      const [where, ...specs] = plainArgs(rest);
      const none = [
        { dir: remote ? REMOTE_DIR : dir, remote: "", name: NO_TARGET },
      ];
      if (
        remote ||
        !where ||
        opts.some((o) => o === "--mirror" || o === "--prune")
      )
        return none;
      const deleting = opts.some((o) => o === "--delete" || o === "-d");
      const names = specs
        .filter((sp) => deleting || sp.startsWith(":"))
        .map((sp) =>
          (deleting ? sp : sp.slice(1)).replace(/^refs\/heads\//, ""),
        );
      return names.length
        ? names.map((name) => ({ dir, remote: where, name }))
        : none;
    });
}

// Remote delete facts for every `git push --delete` of a command, in parallel: { [dir|remote|name]: { safe, why } }.
export async function remoteDeleteFacts(
  command: string,
  rules: GuardRules,
  run: RunnerFn,
  env: GuardEnv = {},
): Promise<Record<string, SafeFact | undefined>> {
  const targets = [
    ...new Map(
      remoteDeleteTargets(command, rules, env).map(
        (t): [string, RemoteDeleteTarget] => [remoteDeleteKey(t), t],
      ),
    ).values(),
  ].filter(
    (t) =>
      t.name !== NO_TARGET &&
      PLAIN_PATH.test(t.dir || ".") &&
      /^[\w.-]+$/.test(t.remote ?? ""),
  );
  const facts = await Promise.all(targets.map((t) => remoteDeleteFact(t, run)));
  return Object.fromEntries(
    targets.map((t, i): [string, SafeFact | undefined] => [
      remoteDeleteKey(t),
      facts[i],
    ]),
  );
}
