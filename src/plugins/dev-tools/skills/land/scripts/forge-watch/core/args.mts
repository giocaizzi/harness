// argv and environment in, one validated Config out (or undefined: usage, exit 2).
import { parseRunUrl, type Repo } from "./model.mjs";

export type Target =
  | { mode: "pr"; pr: string }
  | { mode: "review"; pr: string }
  | { mode: "run"; id: string; repo: Repo | undefined }
  | { mode: "commit"; ref: string | undefined };

export interface Config {
  target: Target;
  /** Seconds between polls once the first minute is past. */
  interval: number;
  /** Seconds the whole watch may last. */
  timeout: number;
  /** Log lines printed per failed job. */
  tail: number;
}

/** An environment value that is set and not empty. */
export const nonEmpty = (v: string | undefined): string | undefined =>
  v === undefined || v === "" ? undefined : v;

export const usageLine = (label: string): string =>
  `usage: ${label} [--pr <n> | --review <n> | --run <id|url> | --commit [<sha|ref>]] [--interval <1-3600 s>] [--timeout <1-86400 s>] [--tail <1-200>]`;

/** A plain decimal integer from 1 to `max`: no sign, no leading zero, no whitespace. */
function whole(value: string, max: number): number | undefined {
  if (!/^[1-9][0-9]{0,4}$/.test(value)) return undefined;
  const n = Number(value);
  return n <= max ? n : undefined;
}

const MODE_FLAGS = {
  "--pr": "pr",
  "--review": "review",
  "--run": "run",
  "--commit": "commit",
} as const;
const VALUE_FLAGS = new Set(["--interval", "--timeout", "--tail"]);

interface Raw {
  mode: "pr" | "review" | "run" | "commit" | undefined;
  positional: string | undefined;
  values: Map<string, string>;
}

function scan(argv: readonly string[]): Raw | undefined {
  const raw: Raw = {
    mode: undefined,
    positional: undefined,
    values: new Map(),
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] ?? "";
    if (arg in MODE_FLAGS) {
      if (raw.mode !== undefined) return undefined;
      raw.mode = MODE_FLAGS[arg as keyof typeof MODE_FLAGS];
    } else if (VALUE_FLAGS.has(arg)) {
      const value = argv[++i];
      if (value === undefined) return undefined;
      raw.values.set(arg, value);
    } else if (arg.startsWith("-") || raw.positional !== undefined) {
      return undefined;
    } else {
      raw.positional = arg;
    }
  }
  return raw;
}

function target(raw: Raw): Target | undefined {
  const { mode, positional } = raw;
  if (mode === undefined) {
    return positional === undefined
      ? { mode: "commit", ref: undefined }
      : undefined;
  }
  if (mode === "commit") return { mode, ref: positional };
  if (positional === undefined) return undefined;
  // A PR is whatever `gh pr view` takes (a number, a URL, a branch).
  if (mode === "pr" || mode === "review")
    return positional === "" ? undefined : { mode, pr: positional };
  if (/^[1-9][0-9]*$/.test(positional)) {
    return { mode, id: positional, repo: undefined };
  }
  const url = parseRunUrl(positional);
  return url ? { mode, id: url.id, repo: url.repo } : undefined;
}

/**
 * A PR or review watch polls every 45 s, the other modes every 15 s; all stop after 5400 s unless a flag says
 * otherwise (a value that is set and invalid is usage).
 */
export function parseArgs(argv: readonly string[]): Config | undefined {
  const raw = scan(argv);
  const t = raw && target(raw);
  if (!raw || !t) return undefined;
  const interval = whole(
    raw.values.get("--interval") ??
      (t.mode === "pr" || t.mode === "review" ? "45" : "15"),
    3600,
  );
  const timeout = whole(raw.values.get("--timeout") ?? "5400", 86400);
  const tail = whole(raw.values.get("--tail") ?? "15", 200);
  return interval && timeout && tail
    ? { target: t, interval, timeout, tail }
    : undefined;
}
