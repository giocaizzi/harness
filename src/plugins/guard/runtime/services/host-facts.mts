import type { HostFacts, GuardEnv } from "../../core/types.mjs";
import { statfs } from "node:fs/promises";
import { platform, loadavg, cpus } from "node:os";
import { cpuPercentFrom } from "../../core/host.mjs";
import { resolve, dirname, join } from "node:path";
import {
  existsSync,
  readdirSync,
  readFileSync,
  statSync,
  accessSync,
  constants,
} from "node:fs";
import { execFile } from "node:child_process";
import { cdDirs } from "../../core/engine.mjs";

// Load average on Unix, cpu percent on Windows (sampled), free disk everywhere.
const PLAIN_DIR = /^[\w.@%+=:,\\/~-]+$/;

export async function hostFacts(cwd?: string): Promise<HostFacts> {
  try {
    const fs = await statfs(cwd ?? ".");
    const freeGb = Math.round((fs.bavail * fs.bsize) / 1073741824);
    if (platform() !== "win32") {
      const avg = loadavg()[0] ?? 0;
      return { load1: Math.round(avg * 100) / 100, freeGb };
    }
    const before = cpus();
    await new Promise((r) => setTimeout(r, 300));
    return { cpuPercent: cpuPercentFrom(before, cpus()), freeGb };
  } catch {
    return {};
  }
}

// The Python manager of the project around cwd, from the nearest directory (up to the repo root) with a marker.
export function pythonManager(cwd?: string): string | null {
  try {
    for (let dir = resolve(cwd ?? "."); ; dir = dirname(dir)) {
      const has = (f: string): boolean => existsSync(join(dir, f));
      const requirements = (): boolean =>
        existsSync(dir) &&
        readdirSync(dir).some((f) => /^requirements.*\.txt$/i.test(f));
      if (has("uv.lock")) return "uv";
      if (has("poetry.lock")) return "poetry";
      if (has("Pipfile.lock") || has("Pipfile")) return "pipenv";
      if (has("pyproject.toml")) {
        const toml = readFileSync(join(dir, "pyproject.toml"), "utf8");
        if (/^\[tool\.poetry\]/m.test(toml)) return "poetry";
        return !/^\[project\]/m.test(toml) && requirements() ? "pip" : "uv";
      }
      if (requirements()) return "pip";
      if (has(".git") || dirname(dir) === dir) return null;
    }
  } catch {
    return null;
  }
}

// Blast-radius previews and worktree git checks: argv only (no shell), short timeout, null on failure.
export const run = (
  argv: readonly string[],
  cwd?: string,
  ms = 5000,
): Promise<string | null> =>
  new Promise((res) => {
    const exe = argv[0];
    if (!exe) {
      res(null);
      return;
    }
    execFile(exe, argv.slice(1), { cwd, timeout: ms }, (err, stdout) => {
      res(err ? null : stdout);
    });
  });

export function existingDirs(
  command: string,
  env: GuardEnv,
  cwd?: string,
): Set<string> {
  const dirs = new Set<string>();
  for (const d of cdDirs(command, env)) {
    if (!PLAIN_DIR.test(d)) continue;
    try {
      if (statSync(resolve(cwd ?? ".", d)).isDirectory()) {
        dirs.add(d);
      }
    } catch {
      // missing: the cd may fail
    }
  }
  return dirs;
}

export interface ProtectFactsResult {
  cwd: string;
  root: string;
}

// Where the session is: the repo root (the nearest directory with a .git) and the cwd, `/` separators.
export function protectFacts(cwd?: string): ProtectFactsResult {
  const at = resolve(cwd ?? ".");
  let root = at;
  for (let dir = at; ; dir = dirname(dir)) {
    if (existsSync(join(dir, ".git"))) {
      root = dir;
      break;
    }
    if (dirname(dir) === dir) break;
  }
  const slash = (p: string): string => p.replace(/\\/g, "/");
  return { root: slash(root), cwd: slash(at) };
}

export const slashes = (p: string): string => p.replace(/\\/g, "/");

export const isReadableFile = (path: string): boolean => {
  try {
    accessSync(path, constants.R_OK);
    return statSync(path).isFile();
  } catch {
    return false;
  }
};
export const readText = (path: string): string | null => {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
};
