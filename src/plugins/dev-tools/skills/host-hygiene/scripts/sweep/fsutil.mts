import type { Stats } from "node:fs";
import { WALK_CAP } from "../constants.mjs";
import { lstatSync, readdirSync, chmodSync, renameSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

// ---------------------------------------------------------------- filesystem helpers

/** Depth-first walk without following links; `visit` returns true to stop. Returns whether it stopped. */
function walk(
  root: string,
  visit: (path: string, st: Stats) => boolean,
  skip: readonly string[] = [],
): boolean {
  let seen = 0;
  const step = (path: string): boolean => {
    if (++seen > WALK_CAP) return true;
    let st: Stats;
    try {
      st = lstatSync(path);
    } catch {
      return false;
    }
    if (visit(path, st)) return true;
    if (!st.isDirectory()) return false;
    let names: string[];
    try {
      names = readdirSync(path);
    } catch {
      return false;
    }
    return names.some((name) => !skip.includes(name) && step(join(path, name)));
  };
  return step(root);
}

export function makeWritable(root: string): void {
  walk(root, (path, st) => {
    if (!st.isSymbolicLink()) {
      try {
        chmodSync(path, st.mode | 0o200);
      } catch {
        // git worktree remove reports what is left
      }
    }
    return false;
  });
}

export function modifiedSince(root: string, since: number): boolean {
  return walk(root, (path, st) => path !== root && st.mtimeMs / 1000 > since, [
    ".git",
    "node_modules",
  ]);
}

export function treeSize(root: string): string {
  let bytes = 0;
  walk(root, (_path, st) => {
    if (st.isFile()) bytes += st.size;
    return false;
  });
  return `${(bytes / 1048576).toFixed(1)} MB`;
}

/** True when a process may hold files under dir; any error counts as in use. */
export function inUse(dir: string): boolean {
  if (process.platform === "win32") {
    const probe = `${dir}.sweep-probe`;
    try {
      renameSync(dir, probe);
    } catch {
      return true;
    }
    try {
      renameSync(probe, dir);
    } catch {
      return true;
    }
    return false;
  }
  const r = spawnSync("lsof", ["+D", dir], {
    encoding: "utf8",
    timeout: 120000,
    maxBuffer: 64 * 1024 * 1024,
  });
  if (r.error || r.status === null || r.status > 1) return true;
  return r.stdout.split("\n").filter((l) => l.trim() !== "").length > 1;
}
