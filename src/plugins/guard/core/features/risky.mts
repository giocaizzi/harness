import { defined } from "../command/util.mjs";
import { gitPlain, matchable, pipelines } from "../command/analysis.mjs";
import {
  NO_TARGET,
  REMOTE_DIR,
  UNKNOWN_DIR,
  segments,
} from "../command/segments.mjs";
import {
  REMOVAL,
  branchTargets,
  plainArgs,
  removalTargets,
  safeBranchDelete,
  safeRefDelete,
  safeRemoteDelete,
  safeRemoval,
} from "./deletes.mjs";
import { CAP, sleepRead, pollLoop, watchRead } from "./poll-loop.mjs";
import { withoutBodies } from "./shell-words.mjs";
import { leaseCurrent, leaseProtected, leaseTargets } from "./lease-push.mjs";
import type {
  PipelinePart,
  RiskyRule,
  Pipeline,
  ExecutableOptions,
  GuardRules,
  DenyRule,
  GuardEnv,
  SafeFact,
  PushFact,
  CommandDecision,
} from "../types.mjs";
import type { RuleId } from "../toggles.mjs";

// A `pipeline` rule fires on one pipeline whose code matches, whose text matches `raw` and not `unless`. A `help` rule
// leaves out a secret CLI that only prints its usage (`bws secret get --help`, `op help`, `gh auth token -h`): the help
// flag last and not after an option (where it could be that option's value), or a `help` subcommand. A file reader is never left out: BSD `cat .env --help`
// prints the file.
const HELP_CLI = /^(?:bws?|op|pass|security|chezmoi|gcloud|az|gh|printenv)$/;
const helpOnly = ({ vals }: PipelinePart) =>
  HELP_CLI.test(vals[0]?.replace(/^.*[\\/]/, "") ?? "") &&
  ((/^(?:--help|-h)$/.test(defined(vals.at(-1))) &&
    !defined(vals.at(-2)).startsWith("-")) ||
    vals[1] === "help");
const pipelineCode = (r: RiskyRule, p: Pipeline) =>
  r.help
    ? p.parts
        .filter((x) => !helpOnly(x))
        .map((x) => x.code)
        .join(" | ")
    : p.code;
const pipelineHit = (r: RiskyRule, p: Pipeline) =>
  riskyRe(r).test(pipelineCode(r, p)) &&
  (!r.raw || new RegExp(r.raw, "i").test(p.raw)) &&
  !(r.unless && new RegExp(r.unless, "i").test(p.raw));

export const hit = <T extends { match: string }>(
  rules: T[],
  command: string,
  opts?: ExecutableOptions,
) => rules.find((r) => new RegExp(r.match, "i").test(matchable(command, opts)));

// A risky rule's `raw` must also match the command as written (quoted text included). `case` rules match
// case-sensitively; `skipInjected` rules do not look inside a value injected into a variable.
export const riskyRe = (r: Pick<RiskyRule, "match" | "case"> | undefined) => {
  if (!r) throw new Error("Missing risky rule");
  return new RegExp(r.match, r.case ? "" : "i");
};
export const riskyMatch = (r: RiskyRule, command: string) =>
  r.pipeline
    ? pipelines(command, { injected: !r.skipInjected }).some((p) =>
        pipelineHit(r, p),
      )
    : riskyRe(r).test(matchable(command, { injected: !r.skipInjected })) &&
      (!r.raw || new RegExp(r.raw, "i").test(command));

const CHECKS: Record<NonNullable<DenyRule["check"]>, (c: string) => boolean> = {
  "poll-loop": pollLoop,
  "watch-read": watchRead,
  "sleep-read": sleepRead,
};
// A rule with a `check` prefilters on the command with its quotes and escapes removed too (`'gh'`, `"sleep"`): the
// check reads the words itself.
const denyHit = (r: DenyRule, command: string) => {
  const re = new RegExp(r.match, "i");
  return r.check
    ? command.length <= CAP &&
        (re.test(matchable(command)) ||
          re.test(withoutBodies(command).replace(/["'\\]/g, ""))) &&
        CHECKS[r.check](command)
    : re.test(matchable(command));
};

// The deny rule a command hits, so adapters gather repo facts (the Python manager) only when one applies.
export const deniedBy = (
  command: string,
  rules: GuardRules,
  toggles: Partial<Record<RuleId, boolean>> = {},
): DenyRule | undefined =>
  (rules.deny ?? [])
    .filter((r) => toggles[r.toggle ?? "python"] !== false)
    .find((r) => denyHit(r, command));
// Where the denied command runs, relative to the cwd ('' for the cwd itself): `cd <uv repo> && pip install x` is
// judged by that repo's manager. Null when it cannot be known (an unfollowed cd) or it runs on another host.
export function deniedDir(
  command: string,
  rules: GuardRules,
  env: GuardEnv = {},
): string | null {
  const rule = deniedBy(command, rules);
  if (!rule) return null;
  const at = segments(command, env).find(({ seg }) =>
    new RegExp(rule.match, "i").test(seg),
  );
  if (!at || at.remote || at.dir.startsWith(UNKNOWN_DIR)) return null;
  return at.dir;
}

// The pipeline a risky rule fires on, at whatever level of the command it sits: { raw, depth, siblings, host, top }.
// The whole command when no single pipeline matches (an opaque payload).
function riskyStep(command: string, rule: RiskyRule) {
  const all = pipelines(command, { injected: !rule.skipInjected });
  const hit = all.find((p) =>
    rule.pipeline
      ? pipelineHit(rule, p)
      : riskyRe(rule).test(p.code) &&
        (!rule.raw || new RegExp(rule.raw, "i").test(p.raw)),
  );
  return (
    hit ?? {
      raw: command.trim(),
      depth: 0,
      siblings: all[0]?.top ?? 1,
      host: undefined,
      top: all[0]?.top ?? 1,
    }
  );
}

// What the risky part does, in plain words, with the targets the guard resolved.
const shown = (t: string) =>
  t.startsWith(`${REMOTE_DIR}/`)
    ? t.slice(REMOTE_DIR.length + 1)
    : t.startsWith(`${UNKNOWN_DIR}/`)
      ? `${t.slice(UNKNOWN_DIR.length + 1)} (after a cd the guard cannot follow)`
      : t === NO_TARGET
        ? "paths it cannot read (from a pipe or xargs)"
        : t;
function summary(
  command: string,
  rule: RiskyRule,
  step: Pick<Pipeline, "raw" | "host">,
  rules: GuardRules,
  env: GuardEnv,
) {
  const list = (xs: string[]) => [...new Set(xs)].join(", ");
  if (REMOVAL.has(rule.id)) {
    const targets = removalTargets(command, rules, env);
    if (rule.id === "worktree-rm")
      return `Force-removes worktree${targets.length > 1 ? "s" : ""} ${list(targets.map(shown))}`;
    return `Deletes${targets.length > 1 ? ` ${String(targets.length)} paths` : ""} recursively: ${list(targets.map(shown))}`;
  }
  if (rule.id === "branch-delete") {
    const names = branchTargets(command, rules, env).map((b) =>
      b.dir === REMOTE_DIR
        ? `${b.name} (on another host)`
        : b.dir
          ? `${b.name} (in ${b.dir})`
          : b.name,
    );
    return `Deletes branch${names.length > 1 ? "es" : ""} ${list(names.length ? names : ["(unread)"])}`;
  }
  if (rule.id === "force") {
    const args = plainArgs(/\bpush\b(.*)$/.exec(gitPlain(step.raw))?.[1] ?? "");
    if (leaseCurrent(step.raw, rules, env))
      return "Lease-pushes the current branch, which is main, master, the default branch, could not be read or may be changed by an earlier step";
    return `Force-pushes${args.length ? ` ${args.join(" ")}` : " the current branch"}`;
  }
  return rule.say ?? defined(rule.why[0]).toUpperCase() + rule.why.slice(1);
}

export function evaluateRiskyCommand(
  command: string,
  rules: GuardRules,
  env: GuardEnv,
  worktrees: Record<string, SafeFact | undefined>,
  regenerable: Record<string, boolean | undefined>,
  branches: Record<string, SafeFact | undefined>,
  refs: Record<string, SafeFact | undefined>,
  pushes: Record<string, PushFact | undefined>,
  remoteDeletes: Record<string, SafeFact | undefined>,
): CommandDecision | null {
  const exempt = new Set([
    ...(safeRemoval(command, rules, env, worktrees, regenerable)
      ? REMOVAL
      : []),
    ...(safeBranchDelete(command, rules, branches, env)
      ? ["branch-delete"]
      : []),
    ...(safeRefDelete(command, rules, refs, env) ? ["gh-delete"] : []),
    ...(safeRemoteDelete(command, rules, remoteDeletes, env)
      ? ["push-delete"]
      : []),
  ]);
  // A bare lease push is the `force` rule's when its branch is protected or unreadable (pushFacts).
  const leaseHit = leaseTargets(command, rules, env).some((d) =>
    leaseProtected(pushes[d]),
  );
  const risky =
    rules.risky.find((r) => riskyMatch(r, command) && !exempt.has(r.id)) ??
    (leaseHit ? rules.risky.find((r) => r.id === "force") : undefined);
  if (!risky) return null;

  const why = [
    ...Object.entries(worktrees)
      .filter(([, f]) => !defined(f).safe)
      .map(([t, f]) => `\nWorktree ${t}: ${defined(f).why}`),
    ...Object.entries(branches)
      .filter(([, f]) => !defined(f).safe)
      .map(
        ([k, f]) =>
          `\nBranch ${k.slice(k.indexOf("|") + 1)}: ${defined(f).why}`,
      ),
    ...Object.entries(refs)
      .filter(([, f]) => !defined(f).safe)
      .map(
        ([k, f]) =>
          `\nRef ${k.slice(k.lastIndexOf("|") + 1)}: ${defined(f).why}`,
      ),
    ...Object.entries(remoteDeletes)
      .filter(([, f]) => !defined(f).safe)
      .map(
        ([k, f]) =>
          `\nRemote branch ${k.slice(k.lastIndexOf("|") + 1)}: ${defined(f).why}`,
      ),
  ].join("");
  const step = riskyStep(command, risky);
  const what = summary(command, risky, step, rules, env);
  const where = step.host ? ` on ${step.host}` : "";
  const shown = step.raw !== command.trim() ? `\nStep: ${step.raw}` : "";
  const rule = `\nRule: ${risky.id} (${risky.why})`;
  // A risky step buried in a long chain, or in a shell -c, eval or ssh payload next to other commands, is hard to
  // read at the prompt: the agent runs it on its own instead (owner decision D15).
  if (step.top > 3 || (step.depth > 0 && step.siblings >= 3)) {
    return {
      action: "deny",
      rule: risky.id,
      split: true,
      reason: `Risky step buried in a longer command: ${what}${where}.${shown}${rule}${why}\nRun the risky step as its own simple command, not inside bash -c, eval or ssh next to other commands or in a chain of more than 3, so the user can read what they approve. Then retry.`,
    };
  }
  return {
    action: "ask",
    rule: risky.id,
    command,
    reason: `Risky command: ${what}${where}.${shown}${rule}${why}`,
  };
}
