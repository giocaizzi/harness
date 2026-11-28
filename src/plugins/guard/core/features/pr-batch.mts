import { stackTargets } from "./stack.mjs";
import { segments } from "../command/segments.mjs";
import { PLAIN_PATH } from "./deletes.mjs";
import type {
  ReadText,
  PrBatchFact,
  GuardRules,
  RunnerFn,
  GuardEnv,
  PrOverlap,
  CommandDecision,
  OpenPr,
  PrBranches,
} from "../types.mjs";

// ---- pr-batch: the fewest PRs across agents.

// A glob of the ignore list: `**/` is any leading directories (or none), `*` stays inside a path segment.
const globRe = (glob: string) =>
  new RegExp(
    `^${glob
      .split("**/")
      .map((part) =>
        part.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, "[^/]*"),
      )
      .join("(?:.*/)?")}$`,
  );
const BOT_BRANCH = /^(?:dependabot|renovate|release-please)[-/]/;

const unquote = (v: string) => v.replace(/^(["'])(.*)\1$/, "$2");
// The Split-Reason a PR command carries: SPLIT_REASON=<v> before the command, `Split-Reason: <v>` in --body or in the
// --body-file file. Matched exact, case-insensitive, trimmed against the list; another or an empty value is invalid.
function splitReason(
  command: string,
  seg: string,
  dir: string,
  reasons: string[],
  read: ReadText,
): PrBatchFact["reason"] {
  const fromEnv = /(?:^|[\s;&|(])SPLIT_REASON=("[^"]*"|'[^']*'|\S*)/.exec(
    seg,
  )?.[1];
  const fromBody = /Split-Reason:[ \t]*([^\n\r"'\\`]*)/i.exec(command)?.[1];
  const file = /(?:--body-file|-F)(?:[ \t]+|=)("[^"]*"|'[^']*'|[^\s;&|]+)/.exec(
    command,
  )?.[1];
  const fromFile =
    file === undefined
      ? undefined
      : /^[ \t]*Split-Reason:[ \t]*(.*)$/im.exec(
          read(unquote(file), dir || undefined) ?? "",
        )?.[1];
  const value =
    fromEnv === undefined ? (fromBody ?? fromFile) : unquote(fromEnv);
  if (value === undefined) return { kind: "none" };
  const clean = value.trim().toLowerCase();
  return reasons.includes(clean)
    ? { kind: "valid", value: clean }
    : { kind: "invalid" };
}

// Facts for every PR-creating command: its Split-Reason, and the other open PRs of the author that share a file with
// it (not a lockfile, CHANGELOG or plugin manifest). Any read error, no forge, a bot branch or no overlap is no
// overlap (fail open). A reason that is given makes the reads unnecessary.
export async function prBatchFacts(
  command: string,
  rules: GuardRules,
  run: RunnerFn,
  env: GuardEnv = {},
  read: ReadText = () => null,
): Promise<Record<string, PrBatchFact | undefined>> {
  const rule = rules.prBatch;
  const re = rule && new RegExp(rule.match, "i");
  if (!rule || !re) return {};
  const out: Record<string, PrBatchFact | undefined> = {};
  const creates = stackTargets(command, rules, env).filter(
    (t) => t.verb === "create",
  );
  for (const { seg, dir, remote } of segments(command, env)) {
    if (remote || !re.test(seg)) continue;
    const reason = splitReason(command, seg, dir, rule.reasons, read);
    // Which open PRs below this one are no overlap: a `gh stack submit` bases each layer on the one below; a
    // `gh pr create` only when its base already holds the layer; glab and az never.
    const layer: LayerExempt = /\bgh\s+stack\s+submit\b/.test(seg)
      ? "any"
      : /\bgh\s+pr\s+create\b/.test(seg)
        ? { base: creates.find((t) => t.dir === dir)?.base ?? null }
        : "none";
    out[dir] = {
      reason,
      overlaps:
        reason.kind === "none" && PLAIN_PATH.test(dir || ".")
          ? await openOverlaps(dir, rule.ignore, run, layer)
          : [],
    };
  }
  return out;
}

type LayerExempt = "any" | "none" | { base: string | null };

async function openOverlaps(
  dir: string,
  ignore: string[],
  run: RunnerFn,
  layer: LayerExempt,
): Promise<PrOverlap[]> {
  const sh = (argv: string[]) =>
    Promise.resolve()
      .then(() => run(argv, dir || undefined))
      .catch(() => null);
  const git = (...args: string[]) => sh(["git", ...args]);
  try {
    const [current, def, top] = await Promise.all([
      git("branch", "--show-current"),
      git("symbolic-ref", "--short", "refs/remotes/origin/HEAD"),
      git("rev-parse", "--show-toplevel"),
    ]);
    const branch = current?.trim() ?? "";
    if (!def?.trim() || BOT_BRANCH.test(branch)) return [];
    const base = (await git("merge-base", def.trim(), "HEAD"))?.trim();
    const changed = base
      ? await git("diff", "--name-only", `${base}..HEAD`)
      : null;
    const [listed, trees] = await Promise.all([
      sh([
        "gh",
        "pr",
        "list",
        "--author",
        "@me",
        "--state",
        "open",
        "--json",
        "number,headRefName,files",
        "--limit",
        "50",
      ]),
      git("worktree", "list", "--porcelain"),
    ]);
    if (changed == null || listed == null) return [];
    const skip = ignore.map(globRe);
    const mine = new Set(
      changed.split(/\r?\n/).filter((f) => f && !skip.some((g) => g.test(f))),
    );
    const parsed: unknown = JSON.parse(listed);
    if (!Array.isArray(parsed)) return [];
    const checkedOut = new Map<string, string>();
    let path = "";
    for (const line of (trees ?? "").split(/\r?\n/)) {
      if (line.startsWith("worktree ")) path = line.slice(9);
      else if (line.startsWith("branch refs/heads/"))
        checkedOut.set(line.slice(18), path);
    }
    const candidates: {
      files: string[];
      head: string;
      number: number;
      all: string[];
    }[] = [];
    for (const pr of parsed as unknown[]) {
      if (typeof pr !== "object" || pr === null) continue;
      const { number, headRefName, files } = pr as Record<string, unknown>;
      if (
        typeof number !== "number" ||
        typeof headRefName !== "string" ||
        headRefName === branch ||
        BOT_BRANCH.test(headRefName) ||
        !Array.isArray(files)
      )
        continue;
      const all = (files as unknown[])
        .map((f) =>
          typeof f === "object" && f !== null
            ? (f as Record<string, unknown>).path
            : undefined,
        )
        .filter((f): f is string => typeof f === "string");
      const shared = all.filter((f) => mine.has(f));
      if (shared.length)
        candidates.push({ files: shared, head: headRefName, number, all });
    }
    // A PR whose head is an ancestor of HEAD and not yet in the default branch is a layer below this one (the
    // `stackFacts` test): it is no overlap, and this PR's own files are the diff from it, but only when the
    // create's base already holds it (the base is its head, or `origin/<head>` is an ancestor of `origin/<base>`).
    const target = (
      typeof layer === "object" ? (layer.base ?? def.trim()) : ""
    ).replace(/^origin\//, "");
    const safeTarget = /^[\w./@+-]+$/.test(target) && !target.startsWith("-");
    const lower = await Promise.all(
      candidates.map(async (c) => {
        if (layer === "none") return null;
        if (typeof layer === "object" && !safeTarget) return null;
        const ref = `origin/${c.head}`;
        const [onTop, inDefault] = await Promise.all([
          git("merge-base", "--is-ancestor", ref, "HEAD"),
          git("merge-base", "--is-ancestor", ref, def.trim()),
        ]);
        if (onTop == null || inDefault != null) return null;
        if (
          typeof layer === "object" &&
          target !== c.head &&
          (await git("merge-base", "--is-ancestor", ref, `origin/${target}`)) ==
            null
        )
          return null;
        const diff = await git("diff", "--name-only", `${ref}..HEAD`);
        return diff == null
          ? null
          : new Set(
              diff
                .split(/\r?\n/)
                .filter((f) => f && !skip.some((g) => g.test(f))),
            );
      }),
    );
    const diffs = lower.filter((d): d is Set<string> => d !== null);
    const own = diffs.length
      ? new Set([...mine].filter((f) => diffs.every((d) => d.has(f))))
      : mine;
    const overlaps: PrOverlap[] = [];
    candidates.forEach((c, i) => {
      if (lower[i]) return;
      const shared = c.all.filter((f) => own.has(f));
      if (!shared.length) return;
      const where = checkedOut.get(c.head);
      overlaps.push({
        files: shared,
        head: c.head,
        number: c.number,
        ...(where && where !== top?.trim() ? { worktree: where } : {}),
      });
    });
    return overlaps;
  } catch {
    return [];
  }
}

const PR_REASON_ERROR = (reasons: string[]) =>
  `Split-Reason must be one of: ${reasons.join(", ")}`;

// A new PR that shares files with another open PR of the author: denied unless it carries a listed Split-Reason. A PR
// another running session holds (its branch is checked out in another worktree) only gets a hint.
export function evaluatePrBatch(
  rules: GuardRules,
  facts: Record<string, PrBatchFact | undefined>,
): { decision?: CommandDecision; hint?: string; accepted?: string } {
  const rule = rules.prBatch;
  const all = Object.values(facts).filter((f) => f !== undefined);
  if (!rule || !all.length) return {};
  const list = (fs: string[]) => fs.slice(0, 5).join(", ");
  const hints: string[] = [];
  let accepted: string | undefined;
  for (const fact of all) {
    if (fact.reason.kind === "invalid")
      return {
        decision: {
          action: "deny",
          rule: rule.id,
          reason: PR_REASON_ERROR(rule.reasons),
          attrs: { reason: "invalid" },
        },
      };
    if (fact.reason.kind === "valid") {
      accepted = fact.reason.value;
      continue;
    }
    for (const o of fact.overlaps) {
      if (o.worktree)
        hints.push(
          `PR #${String(o.number)} (\`${o.head}\`, checked out in \`${o.worktree}\`) touches ${list(o.files)}: coordinate with that session (\`subagent-orchestration\`).`,
        );
      else
        return {
          decision: {
            action: "deny",
            rule: rule.id,
            reason: `PR #${String(o.number)} already touches ${list(o.files)} and no running session owns its branch \`${o.head}\`: commit to that branch instead (one PR per coherent deliverable, \`github-pull-requests\` rule 1). If this work depends on #${String(o.number)}, it is a stack layer: rebuild it on \`${o.head}\` and open it with \`gh pr create --base ${o.head}\` (no Split-Reason needed). Only if the split is one of ${rule.reasons.join(", ")}, add \`Split-Reason: <value>\` to the PR body (or \`SPLIT_REASON=<value>\` before \`gh stack submit\`) and retry.`,
            attrs: { reason: "none" },
          },
        };
    }
  }
  return {
    ...(hints.length ? { hint: hints.join("\n") } : {}),
    ...(accepted ? { accepted } : {}),
  };
}

export function isOpenPr(value: unknown): value is OpenPr {
  return (
    typeof value === "object" &&
    value !== null &&
    "number" in value &&
    typeof value.number === "number" &&
    "headRefName" in value &&
    typeof value.headRefName === "string"
  );
}
export function isPrBranches(value: unknown): value is PrBranches {
  return (
    typeof value === "object" &&
    value !== null &&
    (!("headRefName" in value) || typeof value.headRefName === "string") &&
    (!("baseRefName" in value) || typeof value.baseRefName === "string")
  );
}
