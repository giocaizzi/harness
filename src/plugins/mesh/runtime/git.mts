// Where a session works, as git sees it. The runner is injected, so tests need no repository.

import { realpathSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";

import type { Run } from "./process.mjs";

export interface WorkFacts {
  cwd: string;
  /** The repository all its worktrees share; null outside git. */
  repo: string | null;
  /** The git toplevel of `cwd`; null outside git and in a bare repository. */
  worktree: string | null;
  branch: string | null;
}

const canonical = (path: string): string => {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
};

/**
 * The repository identity shared by every worktree: the parent of the common `.git` directory (the main
 * checkout's root), else the common directory itself (a bare repository).
 */
const repoOf = (common: string): string =>
  basename(common) === ".git" ? dirname(common) : common;

/** The canonical working directory, its repository, worktree and branch (null outside git, or detached). */
export function workFacts(cwd: string, runner: Run): WorkFacts {
  const here = canonical(cwd);
  // `--path-format` needs git 2.31: an older git rejects it, so ask plainly (a relative answer resolves below).
  const common = (
    runner("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], {
      cwd: here,
    }) ?? runner("git", ["rev-parse", "--git-common-dir"], { cwd: here })
  )?.trim();
  if (common === undefined || common.length === 0) {
    return { cwd: here, repo: null, worktree: null, branch: null };
  }
  const top = runner("git", ["rev-parse", "--show-toplevel"], {
    cwd: here,
  })?.trim();
  const head = runner("git", ["rev-parse", "--abbrev-ref", "HEAD"], {
    cwd: here,
  })?.trim();
  return {
    cwd: here,
    repo: repoOf(canonical(resolve(here, common))),
    worktree: top === undefined || top.length === 0 ? null : canonical(top),
    branch:
      head === undefined || head.length === 0 || head === "HEAD" ? null : head,
  };
}
