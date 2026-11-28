import { epochOf, isRecord, run, text } from "./process.mjs";
import {
  git,
  gitText,
  hasCommit,
  isAncestor,
  listWorktrees,
  real,
  type Ctx,
  type OriginHold,
} from "./context.mjs";
import type { Pr, SweepConfig } from "../types.mjs";
import { join } from "node:path";
import { readFileSync } from "node:fs";

/** Parse `gh pr list --json ...` output; undefined when it is not a PR array. */
export function parsePrs(raw: string): Pr[] | undefined {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (!Array.isArray(data)) return undefined;
  const prs: Pr[] = [];
  for (const entry of data) {
    if (!isRecord(entry) || typeof entry.number !== "number") continue;
    const author = entry.author;
    prs.push({
      number: entry.number,
      state: text(entry.state).toUpperCase(),
      headRefName: text(entry.headRefName),
      headRefOid: text(entry.headRefOid),
      baseRefName: text(entry.baseRefName),
      closedAt: epochOf(entry.closedAt),
      mergedAt: epochOf(entry.mergedAt),
      updatedAt: epochOf(entry.updatedAt),
      author: isRecord(author) ? text(author.login) : "",
    });
  }
  return prs;
}

// ---------------------------------------------------------------- origin facts

export function openContext(cfg: SweepConfig): Ctx | string {
  const dir = cfg.repo;
  const probe = { dir };
  const common = gitText(
    probe,
    "rev-parse",
    "--path-format=absolute",
    "--git-common-dir",
  );
  if (common === undefined) return `${dir} is not a git repository`;
  if (gitText(probe, "remote", "get-url", "origin") === undefined) {
    return "no origin remote";
  }
  const trees = listWorktrees(probe);
  const head = gitText(
    probe,
    "symbolic-ref",
    "-q",
    "--short",
    "refs/remotes/origin/HEAD",
  );
  const fallback = ["main", "master"].find(
    (b) =>
      git(probe, "rev-parse", "-q", "--verify", `refs/remotes/origin/${b}`)
        .code === 0,
  );
  const defaultBranch = head?.replace(/^origin\//, "") ?? fallback;
  if (defaultBranch === undefined) return "cannot tell the default branch";
  const version = /(\d+)\.(\d+)/.exec(git(probe, "--version").out);
  return {
    cfg,
    dir,
    common,
    sweepDir: join(common, "sweep"),
    main: real(trees[0]?.path ?? dir),
    current: real(gitText(probe, "rev-parse", "--show-toplevel") ?? dir),
    defaultBranch,
    defaultOid: "",
    offline: false,
    prs: undefined,
    user: undefined,
    mergedHeads: [],
    doomed: new Set(),
    archives: [],
    gitVersion: [Number(version?.[1] ?? 0), Number(version?.[2] ?? 0)],
    log: [],
  };
}

export function loadPrs(ctx: Ctx): void {
  const { cfg } = ctx;
  if (cfg.prsFile !== undefined) {
    try {
      ctx.prs = parsePrs(readFileSync(cfg.prsFile, "utf8"));
    } catch {
      ctx.prs = undefined;
    }
    ctx.user = cfg.ghUser;
    return;
  }
  if (ctx.offline) return;
  const r = run(
    "gh",
    [
      "pr",
      "list",
      "--state",
      "all",
      "--limit",
      "1000",
      "--json",
      "number,state,headRefName,headRefOid,baseRefName,closedAt,mergedAt,updatedAt,author",
    ],
    ctx.dir,
    120000,
  );
  if (r.code === 0) ctx.prs = parsePrs(r.out);
  ctx.user =
    cfg.ghUser ??
    (ctx.prs === undefined
      ? undefined
      : run(
          "gh",
          ["api", "user", "--jq", ".login"],
          ctx.dir,
          30000,
        ).out.trim() || undefined);
}

interface Branch {
  name: string;
  oid: string;
  date: number;
}

export function refs(ctx: Ctx, prefix: string, strip: number): Branch[] {
  const r = git(
    ctx,
    "for-each-ref",
    `--format=%(refname:lstrip=${String(strip)})%09%(objectname)%09%(committerdate:unix)`,
    prefix,
  );
  if (r.code !== 0) return [];
  return r.out
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [name = "", oid = "", date = "0"] = line.split("\t");
      return { name, oid, date: Number(date) };
    });
}

/** Fetch heads of merged PRs that may hold a candidate tip (once, objects only). */
export function fetchMergedHeads(ctx: Ctx, since: number): void {
  const merged = (ctx.prs ?? []).filter(
    (pr) =>
      pr.state === "MERGED" &&
      pr.headRefOid !== "" &&
      (pr.mergedAt ?? Number.MAX_SAFE_INTEGER) >= since,
  );
  const wanted = merged
    .filter((pr) => !hasCommit(ctx, pr.headRefOid))
    .sort((a, b) => (b.mergedAt ?? 0) - (a.mergedAt ?? 0))
    .slice(0, 100);
  if (wanted.length > 0) {
    const specs = wanted.map((pr) => `refs/pull/${String(pr.number)}/head`);
    if (
      git(ctx, "fetch", "--quiet", "--no-tags", "origin", ...specs).code !== 0
    ) {
      for (const spec of specs) {
        git(ctx, "fetch", "--quiet", "--no-tags", "origin", spec);
      }
    }
  }
  ctx.mergedHeads = merged
    .filter((pr) => hasCommit(ctx, pr.headRefOid))
    .map((pr) => ({ number: pr.number, oid: pr.headRefOid }));
}

export function loadArchives(ctx: Ctx): void {
  const r = git(ctx, "ls-remote", "origin", "refs/archive/*");
  if (r.code !== 0) return;
  ctx.archives = r.out
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [oid = "", ref = ""] = line.split("\t");
      return { oid, ref };
    });
}

/** Where origin holds this tip, if anywhere. */
export function heldByOrigin(ctx: Ctx, oid: string): OriginHold | undefined {
  const remote = (
    gitText(
      ctx,
      "for-each-ref",
      "--contains",
      oid,
      "--format=%(refname:lstrip=3)",
      "refs/remotes/origin",
    ) ?? ""
  )
    .split("\n")
    .find((name) => name !== "" && !ctx.doomed.has(name));
  if (remote) return { ref: `refs/heads/${remote}`, via: `origin/${remote}` };
  for (const head of ctx.mergedHeads) {
    if (isAncestor(ctx, oid, head.oid)) {
      return {
        ref: `refs/pull/${String(head.number)}/head`,
        via: `merged PR #${String(head.number)}`,
      };
    }
  }
  for (const archive of ctx.archives) {
    if (hasCommit(ctx, archive.oid) && isAncestor(ctx, oid, archive.oid)) {
      return { ref: archive.ref, via: archive.ref };
    }
  }
  return undefined;
}
