import { git, gitText, listWorktrees, type Ctx, ymd } from "./context.mjs";
import { worktreeState } from "./classify.mjs";
import { makeWritable } from "./fsutil.mjs";
import { scanFailure } from "./scan.mjs";
import { type Run } from "./process.mjs";
import type { Item, LogLine } from "../types.mjs";
import { mkdirSync, appendFileSync, existsSync } from "node:fs";
import { join } from "node:path";

// ---------------------------------------------------------------- applying

function record(
  ctx: Ctx,
  kind: string,
  item: Item,
  reason: string,
  restore: string,
): void {
  const line: LogLine = {
    time: new Date(ctx.cfg.now * 1000).toISOString(),
    kind,
    name: item.name,
    oid: item.oid,
    reason,
    restore,
  };
  ctx.log.push(line);
  mkdirSync(ctx.sweepDir, { recursive: true });
  appendFileSync(join(ctx.sweepDir, "log.jsonl"), `${JSON.stringify(line)}\n`);
}

const tipOf = (ctx: Ctx, branch: string): string | undefined =>
  gitText(ctx, "rev-parse", "-q", "--verify", `refs/heads/${branch}^{commit}`);

const restoreBranch = (item: Item, ref: string): string =>
  `git fetch origin ${ref} && git branch ${item.name} ${item.oid}`;

/** Remove the item's worktree (clean only, never --force) and then its branch, both compare-and-delete. */
function removeLocal(ctx: Ctx, item: Item, ref: string, why: string): void {
  if (tipOf(ctx, item.name) !== item.oid) {
    item.done = false;
    item.note = "moved: the branch changed since it was classified";
    record(ctx, "moved", item, item.note, "");
    return;
  }
  const restore = restoreBranch(item, ref);
  if (item.worktree !== undefined && existsSync(item.worktree)) {
    const state = worktreeState(ctx, item.worktree);
    if (state.verdict !== "ok") {
      item.done = false;
      item.note = state.reason;
      return;
    }
    makeWritable(item.worktree);
    const removed = git(ctx, "worktree", "remove", item.worktree);
    if (removed.code !== 0) {
      item.done = false;
      item.note = `git worktree remove refused: ${removed.err.trim().split("\n")[0] ?? ""}`;
      return;
    }
    record(ctx, "remove-worktree", item, `${why}; ${item.worktree}`, restore);
  }
  const holder = listWorktrees(ctx).find((w) => w.branch === item.name);
  if (holder !== undefined) {
    item.done = false;
    item.note = `checked out in ${holder.path}`;
    return;
  }
  const deleted = git(
    ctx,
    "update-ref",
    "-d",
    `refs/heads/${item.name}`,
    item.oid,
  );
  if (deleted.code !== 0) {
    item.done = false;
    item.note = "moved: the branch changed since it was classified";
    record(ctx, "moved", item, item.note, "");
    return;
  }
  git(ctx, "config", "--remove-section", `branch.${item.name}`);
  item.done = true;
  record(ctx, "delete-branch", item, why, restore);
}

function archiveRefOf(ctx: Ctx, item: Item): string {
  const prefix = item.kind === "stash" ? "stash" : item.name;
  return `refs/archive/${prefix}/${ymd(ctx.cfg.now)}-${item.oid.slice(0, 12)}`;
}

/** Scan, push to the archive ref and verify it on origin; undefined means archived. */
function pushArchive(ctx: Ctx, item: Item, ref: string): string | undefined {
  if (item.kind === "local-branch" && tipOf(ctx, item.name) !== item.oid) {
    return "moved: the branch changed since it was classified";
  }
  const failure = scanFailure(ctx, item.oid);
  if (failure !== undefined) return `${failure}: kept local`;
  const pushed = git(ctx, "push", "--quiet", "origin", `${item.oid}:${ref}`);
  if (pushed.code !== 0) {
    return `archive push failed: ${pushed.err.trim().split("\n")[0] ?? ""}`;
  }
  const check = gitText(ctx, "ls-remote", "origin", ref);
  if (check?.split(/\s+/)[0] !== item.oid)
    return "archive not found on origin after the push";
  return undefined;
}

function dropStash(ctx: Ctx, item: Item, ref: string): void {
  const listed = git(ctx, "stash", "list", "--format=%gd%x09%H");
  const index = listed.out
    .split("\n")
    .map((l) => l.split("\t"))
    .find(([, sha]) => sha === item.oid)?.[0];
  if (index === undefined) {
    item.done = false;
    item.note = "stash is gone or changed";
    return;
  }
  const dropped = git(ctx, "stash", "drop", "--quiet", index);
  item.done = dropped.code === 0;
  if (item.done) {
    record(
      ctx,
      "archive-stash",
      item,
      item.reason,
      `git fetch origin ${ref} && git stash apply ${item.oid}`,
    );
  } else item.note = "git stash drop failed";
}

function applyArchives(ctx: Ctx, items: Item[]): void {
  const stashes: Item[] = [];
  for (const item of items.filter((i) => i.verdict === "archive")) {
    const ref = archiveRefOf(ctx, item);
    const failure = pushArchive(ctx, item, ref);
    if (failure !== undefined) {
      item.done = false;
      item.note = failure;
      if (!failure.startsWith("moved")) item.verdict = "list";
      else record(ctx, "moved", item, failure, "");
      continue;
    }
    item.ref = ref;
    if (item.kind === "stash") stashes.push(item);
    else {
      removeLocal(ctx, item, ref, `archived at ${ref}`);
      if (item.done === true) {
        record(
          ctx,
          "archive-branch",
          item,
          `archived at ${ref}`,
          restoreBranch(item, ref),
        );
      }
    }
  }
  // Highest index first, so a drop never renumbers a stash still waiting.
  for (const item of stashes.reverse()) dropStash(ctx, item, item.ref ?? "");
}

function pushDelete(ctx: Ctx, ref: string, oid: string): Run {
  return git(
    ctx,
    "push",
    "--quiet",
    `--force-with-lease=${ref}:${oid}`,
    "origin",
    `:${ref}`,
  );
}

function applyRemote(ctx: Ctx, items: Item[]): void {
  for (const item of items.filter(
    (i) =>
      i.verdict === "delete" &&
      (i.kind === "remote-branch" || i.kind === "archive-ref"),
  )) {
    const ref = item.ref ?? "";
    const pr = item.pr === undefined ? "" : `refs/pull/${String(item.pr)}/head`;
    const restore =
      item.kind === "remote-branch" && pr !== ""
        ? `git fetch origin ${pr} && git push origin ${item.oid}:${ref}`
        : `git push origin ${item.oid}:${ref}`;
    const r = pushDelete(ctx, ref, item.oid);
    item.done = r.code === 0;
    if (item.done) {
      record(
        ctx,
        item.kind === "archive-ref" ? "expire-archive" : "delete-remote-branch",
        item,
        item.reason,
        restore,
      );
    } else {
      item.note =
        "moved or not deletable: the ref changed on origin or the push was refused";
      record(ctx, "moved", item, item.note, "");
    }
  }
}

export function applyAll(ctx: Ctx, items: Item[]): void {
  if (!ctx.offline) applyArchives(ctx, items);
  for (const item of items.filter(
    (i) => i.kind === "local-branch" && i.verdict === "delete",
  )) {
    removeLocal(ctx, item, item.ref ?? "", item.reason);
  }
  if (!ctx.offline) applyRemote(ctx, items);
  git(ctx, "worktree", "prune");
}
