import { run, type Run } from "./process.mjs";
import type { SweepConfig, Pr, LogLine } from "../types.mjs";
import { realpathSync } from "node:fs";

// ---------------------------------------------------------------- repo context

export interface Worktree {
  path: string;
  branch: string | undefined;
}

export interface OriginHold {
  ref: string;
  via: string;
}

export interface Ctx {
  cfg: SweepConfig;
  dir: string;
  common: string;
  sweepDir: string;
  main: string;
  current: string;
  defaultBranch: string;
  defaultOid: string;
  offline: boolean;
  prs: Pr[] | undefined;
  user: string | undefined;
  mergedHeads: { number: number; oid: string }[];
  /** Remote branches this run deletes: their remote-tracking refs hold nothing. */
  doomed: Set<string>;
  archives: { ref: string; oid: string }[];
  gitVersion: [number, number];
  log: LogLine[];
}

export function git(ctx: { dir: string }, ...args: string[]): Run {
  return run("git", args, ctx.dir);
}

export function gitText(
  ctx: { dir: string },
  ...args: string[]
): string | undefined {
  const r = git(ctx, ...args);
  return r.code === 0 ? r.out.trim() : undefined;
}

export function real(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

export function listWorktrees(ctx: { dir: string }): Worktree[] {
  const r = git(ctx, "worktree", "list", "--porcelain");
  if (r.code !== 0) return [];
  return r.out
    .split(/\r?\n\r?\n/)
    .map((block) => {
      const lines = block.split(/\r?\n/);
      const path = lines
        .find((l) => l.startsWith("worktree "))
        ?.slice("worktree ".length);
      const ref = lines
        .find((l) => l.startsWith("branch refs/heads/"))
        ?.slice("branch refs/heads/".length);
      return path === undefined ? undefined : { path, branch: ref };
    })
    .filter((w): w is Worktree => w !== undefined);
}

export const ymd = (epoch: number): string =>
  new Date(epoch * 1000).toISOString().slice(0, 10).replaceAll("-", "");

export function isAncestor(ctx: Ctx, oid: string, of: string): boolean {
  return git(ctx, "merge-base", "--is-ancestor", oid, of).code === 0;
}

export function hasCommit(ctx: Ctx, oid: string): boolean {
  return git(ctx, "cat-file", "-e", `${oid}^{commit}`).code === 0;
}
