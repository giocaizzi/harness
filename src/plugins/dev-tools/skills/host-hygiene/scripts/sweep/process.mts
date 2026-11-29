import { spawnSync } from "node:child_process";

// ---------------------------------------------------------------- process helpers

export interface Run {
  code: number;
  out: string;
  err: string;
}

export function run(
  cmd: string,
  args: string[],
  cwd: string,
  timeout?: number,
): Run {
  const r = spawnSync(cmd, args, {
    cwd,
    encoding: "utf8",
    timeout,
    maxBuffer: 512 * 1024 * 1024,
    windowsHide: true,
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
  });
  if (r.error) return { code: -1, out: "", err: r.error.message };
  return { code: r.status ?? -1, out: r.stdout, err: r.stderr };
}

export function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

export function text(v: unknown): string {
  return typeof v === "string" ? v : "";
}

export function epochOf(v: unknown): number | undefined {
  const t = typeof v === "string" ? Date.parse(v) : Number.NaN;
  return Number.isNaN(t) ? undefined : Math.floor(t / 1000);
}
