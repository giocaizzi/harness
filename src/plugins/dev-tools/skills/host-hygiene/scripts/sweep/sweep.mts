import { git, gitText, type Ctx } from "./context.mjs";
import { fetchMergedHeads, loadArchives, loadPrs, refs } from "./origin.mjs";
import {
  classifyArchives,
  classifyDirs,
  classifyLocal,
  classifyRemote,
  classifyStashes,
} from "./classify.mjs";
import { applyAll } from "./apply.mjs";
import { count, summarize } from "./report.mjs";
import { join } from "node:path";
import {
  mkdirSync,
  statSync,
  rmSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { LOCK_STALE } from "../constants.mjs";
import type { Report, Item } from "../types.mjs";

// ---------------------------------------------------------------- run

export function takeLock(ctx: Ctx): boolean {
  const lock = join(ctx.sweepDir, "lock");
  mkdirSync(ctx.sweepDir, { recursive: true });
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      mkdirSync(lock);
      return true;
    } catch {
      try {
        if (ctx.cfg.now - statSync(lock).mtimeMs / 1000 <= LOCK_STALE)
          return false;
        rmSync(lock, { recursive: true, force: true });
      } catch {
        return false;
      }
    }
  }
  return false;
}

export function stampAge(ctx: Ctx): number {
  try {
    const at = Number(readFileSync(join(ctx.sweepDir, "stamp"), "utf8").trim());
    return Number.isFinite(at) ? ctx.cfg.now - at : Number.POSITIVE_INFINITY;
  } catch {
    return Number.POSITIVE_INFINITY;
  }
}

export function sweep(ctx: Ctx): Report {
  ctx.offline = git(ctx, "fetch", "--prune", "--quiet", "origin").code !== 0;
  ctx.defaultOid =
    gitText(ctx, "rev-parse", `refs/remotes/origin/${ctx.defaultBranch}`) ?? "";
  loadPrs(ctx);
  if (!ctx.offline) loadArchives(ctx);
  const local = refs(ctx, "refs/heads", 2);
  const remote = refs(ctx, "refs/remotes/origin", 3);
  const lonely = [
    ...local.filter(
      (b) =>
        !gitText(
          ctx,
          "for-each-ref",
          "--count=1",
          "--contains",
          b.oid,
          "--format=x",
          "refs/remotes/origin",
        ),
    ),
    ...remote.filter(
      (b) =>
        b.name !== "HEAD" &&
        !(ctx.prs ?? []).some((p) => p.headRefName === b.name),
    ),
  ];
  if (!ctx.offline && lonely.length > 0) {
    fetchMergedHeads(ctx, Math.min(...lonely.map((b) => b.date)));
  }
  const items: Item[] = [];
  // Remote decisions first: a local copy is "on origin" only through a remote branch this run keeps.
  const remoteItems: Item[] = [];
  classifyRemote(ctx, remoteItems);
  for (const i of remoteItems) {
    if (i.verdict === "delete") ctx.doomed.add(i.name);
  }
  classifyLocal(ctx, items);
  items.push(...remoteItems);
  if (!ctx.offline) classifyArchives(ctx, items);
  classifyStashes(ctx, items);
  classifyDirs(ctx, items);
  if (ctx.cfg.apply) applyAll(ctx, items);
  const counts = count(ctx.cfg, items);
  const logPath = join(ctx.sweepDir, "log.jsonl");
  const summary = summarize(ctx, counts, logPath);
  if (ctx.cfg.apply) {
    mkdirSync(ctx.sweepDir, { recursive: true });
    writeFileSync(
      join(ctx.sweepDir, "last.json"),
      `${JSON.stringify({ time: new Date(ctx.cfg.now * 1000).toISOString(), counts, summary, log: logPath })}\n`,
    );
    writeFileSync(
      join(ctx.sweepDir, "stamp"),
      `${String(Math.floor(ctx.cfg.now))}\n`,
    );
  }
  return {
    repo: ctx.dir,
    defaultBranch: ctx.defaultBranch,
    apply: ctx.cfg.apply,
    offline: ctx.offline,
    items,
    counts,
    summary,
    log: logPath,
  };
}
