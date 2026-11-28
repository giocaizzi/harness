import { type Ctx } from "./context.mjs";
import type { SweepConfig, Item, Counts, Report } from "../types.mjs";

// ---------------------------------------------------------------- report

export function count(cfg: SweepConfig, items: Item[]): Counts {
  const happened = (i: Item): boolean => !cfg.apply || i.done === true;
  const where = (kind: Item["kind"], verdict: Item["verdict"]): Item[] =>
    items.filter(
      (i) => i.kind === kind && i.verdict === verdict && happened(i),
    );
  return {
    localBranches: where("local-branch", "delete").length,
    worktrees: items.filter(
      (i) =>
        i.kind === "local-branch" &&
        i.worktree !== undefined &&
        (i.verdict === "delete" || i.verdict === "archive") &&
        happened(i),
    ).length,
    archived:
      where("local-branch", "archive").length +
      where("stash", "archive").length,
    remoteBranches: where("remote-branch", "delete").length,
    expiredArchives: where("archive-ref", "delete").length,
    listed: items.filter((i) => i.verdict === "list").length,
  };
}

export function summarize(ctx: Ctx, c: Counts, logPath: string): string {
  const w = ctx.cfg.apply ? "" : "would ";
  const parts: string[] = [];
  const removed = [
    c.localBranches > 0
      ? `${String(c.localBranches)} local branch${c.localBranches === 1 ? "" : "es"}`
      : "",
    c.worktrees > 0
      ? `${String(c.worktrees)} worktree${c.worktrees === 1 ? "" : "s"}`
      : "",
  ].filter(Boolean);
  if (removed.length > 0)
    parts.push(
      `${w}${ctx.cfg.apply ? "removed" : "remove"} ${removed.join(", ")}`,
    );
  if (c.archived > 0)
    parts.push(
      `${w}${ctx.cfg.apply ? "archived" : "archive"} ${String(c.archived)}`,
    );
  if (c.remoteBranches > 0)
    parts.push(
      `${w}${ctx.cfg.apply ? "deleted" : "delete"} ${String(c.remoteBranches)} stale remote branch${c.remoteBranches === 1 ? "" : "es"}`,
    );
  if (c.expiredArchives > 0)
    parts.push(
      `${w}${ctx.cfg.apply ? "expired" : "expire"} ${String(c.expiredArchives)} archive${c.expiredArchives === 1 ? "" : "s"}`,
    );
  if (c.listed > 0) parts.push(`${String(c.listed)} listed`);
  const body = parts.length > 0 ? parts.join("; ") : "nothing to do";
  return `sweep: ${body}${ctx.cfg.apply ? `; log ${logPath}` : ""}`;
}

const LABEL: Record<Item["kind"], string> = {
  "local-branch": "branch",
  "remote-branch": "origin branch",
  "archive-ref": "archive",
  stash: "stash",
  "unregistered-dir": "dir",
};

export function render(report: Report): string[] {
  const lines: string[] = [];
  for (const i of report.items) {
    if (i.kind === "unregistered-dir") {
      lines.push(
        `unregistered ${i.name} (${i.size ?? "?"}): the owner runs ${i.commands ?? ""}`,
      );
    } else if (i.verdict === "list") {
      lines.push(`list ${LABEL[i.kind]} ${i.name}: ${i.note ?? i.reason}`);
    } else if (i.verdict === "keep") {
      continue;
    } else if (!report.apply) {
      lines.push(`would ${i.verdict} ${LABEL[i.kind]} ${i.name}: ${i.reason}`);
    } else if (i.done === true) {
      lines.push(
        `${i.verdict === "delete" ? "deleted" : "archived"} ${LABEL[i.kind]} ${i.name}: ${i.reason}`,
      );
    } else {
      lines.push(`kept ${LABEL[i.kind]} ${i.name}: ${i.note ?? "not done"}`);
    }
  }
  lines.push(report.summary);
  return lines;
}
