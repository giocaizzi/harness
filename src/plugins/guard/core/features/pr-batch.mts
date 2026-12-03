import { stackTarget } from "./stack.mjs";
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
// overlap (fail open). A reason that is given makes the reads unnecessary. Keyed by directory; a second PR command in
// the same directory is `<dir>#2`, and so on, so each one of a chained command is judged on its own base.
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
  const seen = new Map<string, number>();
  for (const { seg, words, dir, remote } of segments(command, env)) {
    if (remote || !re.test(seg)) continue;
    const n = (seen.get(dir) ?? 0) + 1;
    seen.set(dir, n);
    const reason = splitReason(command, seg, dir, rule.reasons, read);
    const reads = reason.kind === "none" && PLAIN_PATH.test(dir || ".");
    // Which open PRs below this one are no overlap: a `gh stack submit` opens a PR for each layer of its own stack
    // (read from gh-stack's state), so those are this submission; a `gh pr create` only when its own base already
    // holds the layer; glab and az never.
    const layer: LayerExempt = !reads
      ? "none"
      : /\bgh\s+stack\s+submit\b/.test(seg)
        ? { stack: await stackLayers(dir, run, read) }
        : /\bgh\s+pr\s+create\b/.test(seg)
          ? { base: stackTarget(words, dir)?.base ?? null }
          : "none";
    out[n === 1 ? dir : `${dir}#${String(n)}`] = {
      reason,
      overlaps: reads ? await openOverlaps(dir, rule.ignore, run, layer) : [],
    };
  }
  return out;
}

// What a PR command is based on: a create's base (null: the default branch), the stack a `gh stack submit` submits,
// or nothing.
interface StackLayers {
  layers: ReadonlySet<string>;
  trunk: string | null;
}
type LayerExempt = "none" | { base: string | null } | { stack: StackLayers };

// gh-stack's state file, as far as it is read here: every field may be missing or of another type.
interface StackState {
  schemaVersion?: unknown;
  stacks?: unknown;
}
interface StackEntry {
  trunk?: { branch?: unknown } | null;
  branches?: unknown;
}
// The stacks of a state file, bottom layer first, with their trunk; null when it is not schema 1.
function parseStacks(
  text: string,
): { trunk: string | null; layers: string[] }[] | null {
  const state = JSON.parse(text) as StackState | null;
  // A number, string or array parses too: none has `schemaVersion` 1.
  if (state?.schemaVersion !== 1 || !Array.isArray(state.stacks)) return null;
  return (state.stacks as (StackEntry | null)[]).map((s) => ({
    trunk: typeof s?.trunk?.branch === "string" ? s.trunk.branch : null,
    layers: Array.isArray(s?.branches)
      ? (s.branches as ({ branch?: unknown } | null)[]).map((b) =>
          typeof b?.branch === "string" ? b.branch : "",
        )
      : [],
  }));
}
// The stack a `gh stack submit` submits: the layers below the current branch, whose PRs it opens or updates with this
// one, and the trunk the bottom layer targets. Read from gh-stack's state file in git's common directory
// (`<common>/gh-stack`, schema 1: `{ stacks: [{ trunk: { branch }, branches: [{ branch }] }] }`, bottom layer first),
// never from `gh stack view`, which syncs with GitHub and saves the file. No file, another schema, or a branch in no
// stack or in several is no layer, so every open PR below stays an overlap.
async function stackLayers(
  dir: string,
  run: RunnerFn,
  read: ReadText,
): Promise<StackLayers> {
  const git = (...args: string[]) =>
    Promise.resolve()
      .then(() => run(["git", ...args], dir || undefined))
      .catch(() => null);
  const none = { layers: new Set<string>(), trunk: null };
  try {
    const [common, current] = await Promise.all([
      git("rev-parse", "--git-common-dir"),
      git("branch", "--show-current"),
    ]);
    const branch = current?.trim();
    if (!common?.trim() || !branch) return none;
    const text = read(`${common.trim()}/gh-stack`, dir || undefined);
    const mine = (text ? parseStacks(text) : null)?.filter((s) =>
      s.layers.includes(branch),
    );
    const stack = mine?.length === 1 ? mine[0] : undefined;
    if (!stack) return none;
    return {
      layers: new Set(
        stack.layers.slice(0, stack.layers.indexOf(branch)).filter(Boolean),
      ),
      trunk: stack.trunk,
    };
  } catch {
    return none;
  }
}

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
    // `stackFacts` test). It is no overlap, and this PR's own files are the diff from it, when what this PR is based on
    // already holds it: the base is its head, or `origin/<head>` is an ancestor of `origin/<base>`. The base is a
    // create's `--base` (else the default branch), or a stack's trunk for `gh stack submit`. A `gh stack submit` also
    // opens or updates the PRs of the layers below in its own stack: those are this submission, no overlap, and their
    // files count as its own.
    const stack = layer !== "none" && "stack" in layer ? layer.stack : null;
    const based =
      layer === "none"
        ? null
        : "base" in layer
          ? (layer.base ?? def.trim())
          : (layer.stack.trunk ?? def.trim());
    const target = (based ?? "").replace(/^origin\//, "");
    const safeTarget = /^[\w./@+-]+$/.test(target) && !target.startsWith("-");
    const lower = await Promise.all(
      candidates.map(async (c): Promise<Set<string> | "layer" | null> => {
        const layered = stack?.layers.has(c.head) === true;
        if (based === null || (!safeTarget && !layered)) return null;
        const ref = `origin/${c.head}`;
        const [onTop, inDefault] = await Promise.all([
          git("merge-base", "--is-ancestor", ref, "HEAD"),
          git("merge-base", "--is-ancestor", ref, def.trim()),
        ]);
        if (onTop == null || inDefault != null) return null;
        if (layered) return "layer";
        if (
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
    const diffs = lower.filter((d): d is Set<string> => d instanceof Set);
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
