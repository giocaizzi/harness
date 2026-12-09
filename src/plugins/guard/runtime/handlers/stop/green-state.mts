import {
  DEFAULT_TIMEOUT_MS,
  defaultSyncRunner,
  getErrorCode,
  sha,
  type SyncRunner,
} from "./runner.mjs";
import {
  readFileSync,
  mkdirSync,
  writeFileSync,
  renameSync,
  rmSync,
  statfsSync,
} from "node:fs";
import { join, dirname } from "node:path";
import { performance } from "node:perf_hooks";
import {
  pluginDataDir,
  readDataFile,
  readDataFileStrict,
} from "../../services/data.mjs";
import { randomBytes } from "node:crypto";
import { hostCaps } from "../../../core/host.mjs";
import { rules } from "../../../core/rules.mjs";
import { loadavg, platform } from "node:os";

export interface ChangeSet {
  paths: string[];
  rules: string;
}

// The paths changed since `base` (the last green run's HEAD; HEAD when there is none): `git diff` against it with
// renames split into delete and add, plus untracked files, all relative to the repo root, and the text of the repo's
// `.stop-check-ignore` ('' when it has none). Null when git cannot say, which means "run the check".
export function changes(
  cwd: string,
  base?: string,
  run: SyncRunner = defaultSyncRunner,
  timeout = DEFAULT_TIMEOUT_MS,
  now: () => number = () => performance.now(),
): ChangeSet | null {
  const budget = Number.isFinite(timeout)
    ? Math.max(0, timeout)
    : DEFAULT_TIMEOUT_MS;
  const deadline = now() + budget;
  const git = (args: readonly string[], at: string) => {
    const remaining = Math.floor(deadline - now());
    if (remaining <= 0) return null;
    return run("git", args, {
      cwd: at,
      encoding: "utf8",
      windowsHide: true,
      timeout: remaining,
    });
  };
  const top = git(["rev-parse", "--show-toplevel"], cwd);
  if (!top) return null;
  const root = top.status === 0 ? top.stdout.trim() : "";
  if (!root) return null;
  const commit = base && /^[0-9a-f]{40,64}$/.test(base) ? base : "HEAD";
  const diff = git(
    ["diff", "--name-only", "--no-renames", "-z", commit, "--"],
    root,
  );
  const untracked = git(["ls-files", "-o", "--exclude-standard", "-z"], root);
  if (!diff || !untracked || diff.status !== 0 || untracked.status !== 0) {
    return null;
  }
  const paths = `${diff.stdout}\0${untracked.stdout}`
    .split("\0")
    .filter(Boolean);
  let ruleText = "";
  try {
    ruleText = readFileSync(join(root, ".stop-check-ignore"), "utf8");
  } catch {
    // no repo rules: the defaults alone
  }
  return { paths, rules: ruleText };
}

export const stateFile = (cwd: string): string =>
  join(pluginDataDir(), "stop", `${sha(cwd).slice(0, 16)}.txt`);

const GREEN_MAX_BYTES = 4096;
const LOCK_MAX_BYTES = 64;

interface GreenState {
  fp?: string;
  head?: string;
}

export function lastGreen(cwd: string): GreenState {
  const text = readDataFile(stateFile(cwd), GREEN_MAX_BYTES);
  if (text === null) return {};
  const [fp, head] = text.trim().split("\n");
  return { fp, head };
}

export function markGreen(
  cwd: string,
  fp: string,
  run: SyncRunner,
  timeout = DEFAULT_TIMEOUT_MS,
  now: () => number = () => performance.now(),
): void {
  const budget = Number.isFinite(timeout) ? Math.max(0, timeout) : 0;
  if (budget <= 0) return;
  const deadline = now() + budget;
  try {
    const remaining = Math.floor(deadline - now());
    if (remaining <= 0) return;
    const head = run("git", ["rev-parse", "HEAD"], {
      cwd,
      encoding: "utf8",
      windowsHide: true,
      timeout: remaining,
    });
    if (
      deadline - now() <= 0 ||
      getErrorCode(head.error) === "ETIMEDOUT"
    ) {
      return;
    }
    const file = stateFile(cwd);
    mkdirSync(dirname(file), { recursive: true });
    // temp file and rename: whatever sits at the path (a FIFO, a symlink) is replaced, never written through
    const tmp = `${file}.${String(process.pid)}.${randomBytes(4).toString("hex")}.tmp`;
    try {
      writeFileSync(
        tmp,
        head.status === 0 ? `${fp}\n${head.stdout.trim()}` : fp,
        { flag: "wx" },
      );
      renameSync(tmp, file);
    } catch (e: unknown) {
      rmSync(tmp, { force: true });
      throw e;
    }
  } catch {
    // best effort: the next stop just runs the check again
  }
}

// Why the host cannot take a check now, or null. Load average on Unix only (Windows reports 0), free disk everywhere.
export function hostStrain(
  cwd: string,
  env: Readonly<Record<string, string | undefined>> = process.env,
): string | null {
  try {
    const caps = hostCaps(env, rules.host);
    if (caps.off) return null;
    const load1 = loadavg()[0] ?? 0;
    if (platform() !== "win32" && load1 > caps.loadCap) {
      return `load ${String(Math.round(load1 * 10) / 10)}`;
    }
    const fs = statfsSync(cwd);
    const freeGb = (fs.bavail * fs.bsize) / 1073741824;
    return freeGb < caps.freeFloorGb
      ? `${String(Math.round(freeGb))} GB free`
      : null;
  } catch {
    return null;
  }
}

export const lock = (cwd: string): (() => void) | null =>
  takeLock(`${stateFile(cwd)}.lock`);

export function takeLock(file: string): (() => void) | null {
  try {
    mkdirSync(join(file, ".."), { recursive: true });
    writeFileSync(file, String(process.pid), { flag: "wx" });
    return () => {
      rmSync(file, { force: true });
    };
  } catch (err: unknown) {
    const code = getErrorCode(err);
    if (code !== "EEXIST") {
      return () => {
        // lock cleanup ignore
      };
    }
    try {
      const holderPid = Number(readDataFileStrict(file, LOCK_MAX_BYTES));
      process.kill(holderPid, 0);
      return null;
    } catch {
      try {
        rmSync(file, { force: true });
        writeFileSync(file, String(process.pid), { flag: "wx" });
        return () => {
          rmSync(file, { force: true });
        };
      } catch {
        return null;
      }
    }
  }
}
