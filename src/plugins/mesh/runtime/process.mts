// Process facts for the mesh: is a pid alive, when did it start, who are the ancestors of this process, and which
// ancestor is the harness. Everything that spawns goes through an injected runner, so tests feed it canned output.

import { spawnSync } from "node:child_process";
import { basename } from "node:path";

import { parseEtime, type ProcessFacts } from "../core/liveness.mjs";

/** Run a command and return its stdout, or null when it failed or timed out. */
export type Run = (
  command: string,
  args: readonly string[],
  options?: { cwd?: string },
) => string | null;

export const run: Run = (command, args, options) => {
  const result = spawnSync(command, [...args], {
    cwd: options?.cwd,
    encoding: "utf8",
    timeout: 3000,
    windowsHide: true,
    stdio: ["ignore", "pipe", "ignore"],
    env: { ...process.env, LC_ALL: "C" },
  });
  return result.status === 0 ? result.stdout : null;
};

export type Probe = (pid: number) => ProcessFacts;

const SHELLS = new Set([
  "sh",
  "bash",
  "zsh",
  "dash",
  "fish",
  "ksh",
  "csh",
  "tcsh",
  "pwsh",
  "powershell",
  "cmd",
  "env",
]);

/** Whether a process answers at `pid` (a process owned by another user still counts as alive). */
export function pidAnswers(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      error.code === "EPERM"
    );
  }
}

/** The live probe: `kill -0`, then the start time from `ps` (not on Windows, which has none). */
export function makeProbe(
  runner: Run = run,
  now: () => number = Date.now,
  platform: NodeJS.Platform = process.platform,
): Probe {
  return (pid) => {
    if (!pidAnswers(pid)) return { alive: false, startedAt: null };
    if (platform === "win32") return { alive: true, startedAt: null };
    const etime = runner("ps", ["-o", "etime=", "-p", String(pid)]);
    const seconds = etime === null ? null : parseEtime(etime);
    return {
      alive: true,
      startedAt: seconds === null ? null : now() - seconds * 1000,
    };
  };
}

const parentOf = (pid: number, runner: Run): number | null => {
  const out = runner("ps", ["-o", "ppid=", "-p", String(pid)]);
  const parent = out === null ? NaN : Number.parseInt(out.trim(), 10);
  return Number.isInteger(parent) && parent > 1 ? parent : null;
};

/** `pid` and its ancestors, nearest first (the chain stops at init or when `ps` cannot answer). */
export function ancestors(
  pid: number,
  runner: Run = run,
  platform: NodeJS.Platform = process.platform,
  depth = 16,
): number[] {
  const chain = [pid];
  if (platform === "win32") return chain;
  for (let i = 0; i < depth; i++) {
    const last = chain[chain.length - 1];
    const parent = last === undefined ? null : parentOf(last, runner);
    if (parent === null || chain.includes(parent)) break;
    chain.push(parent);
  }
  return chain;
}

/**
 * The process a command hook speaks for: its parent, or that parent's parent when the harness started the hook
 * through a shell. A hook is a short-lived child; the session is the harness process above it.
 */
export function harnessPid(
  hookParent: number,
  runner: Run = run,
  platform: NodeJS.Platform = process.platform,
): number {
  if (platform === "win32") return hookParent;
  let pid = hookParent;
  for (let i = 0; i < 4; i++) {
    const command = runner("ps", ["-o", "comm=", "-p", String(pid)]);
    if (
      command === null ||
      !SHELLS.has(basename(command.trim()).replace(/^-/, ""))
    )
      break;
    const parent = parentOf(pid, runner);
    if (parent === null) break;
    pid = parent;
  }
  return pid;
}
