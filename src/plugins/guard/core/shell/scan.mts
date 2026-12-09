// The shell reader's entry: the unbash AST (parse.mts) walked into simple commands (emit.mts), quoted text blanked,
// heredoc bodies and comments left out. A source the parser cannot read gives null (scanResult) or no commands (scan).

import type { ScannedCommand } from "../types.mjs";
import { emit } from "./emit.mjs";
import { parseShell } from "./parse.mjs";

export const DECODERS = /^(?:base64|gbase64|openssl|xxd|uudecode)$/;
export const ASSIGNMENT = /^[A-Za-z_]\w*=/;

export const basename = (w: string): string =>
  w.replace(/^.*[\\/]/, "").toLowerCase();

const HERE_STRING =
  /(^|[ \t=])@(['"])\r?\n([\s\S]*?)^(['"])@(?=[ \t]*(?:[|;&]|\r?$))/gm;

function shellLiteral(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

// PowerShell here-strings are data, not shell commands. Turn them into shell-quoted text before
// parsing; a leading expression is represented as echo so a later shell/iex pipeline can read it.
// Double-quoted here-strings with `$` remain unmodified because they may run subexpressions.
function powershellHereStrings(src: string): string {
  return src.replace(
    HERE_STRING,
    (
      match,
      prefix: string,
      quote: string,
      body: string,
      close: string,
      offset: number,
    ) => {
      if (quote !== close || (quote === '"' && body.includes("$")))
        return match;
      const before = src.slice(0, offset + prefix.length);
      const lineStart = before.lastIndexOf("\n") + 1;
      const commandPrefix = before.slice(lineStart);
      const atCommandPosition =
        commandPrefix.trim() === "" || /[|;&]\s*$/.test(commandPrefix);
      return `${prefix}${atCommandPosition ? "echo " : ""}${shellLiteral(body)}`;
    },
  );
}

// How many `$(…)` deep the code of a word is read again; past it the source counts as unreadable.
const MAX_NESTING = 32;
let nesting = 0;

// The code of a fragment, as one line (what a word shows of the `$(…)` in it).
function format(commands: readonly ScannedCommand[]): string {
  return commands
    .map((c) => `${c.sep && c.sep !== "\n" ? `${c.sep} ` : ""}${c.code.trim()}`)
    .join(" ")
    .trim();
}

// The commands in `src`; null when the parser cannot read it. Throws past MAX_NESTING or when the walk fails.
function read(src: string): ScannedCommand[] | null {
  const normalized = powershellHereStrings(src);
  const parsed = parseShell(normalized);
  if (!parsed) return null;
  if (nesting >= MAX_NESTING) throw new RangeError("shell nesting");
  nesting++;
  try {
    return emit(normalized, parsed, (inner) => {
      const commands = read(inner);
      if (!commands) throw new RangeError("unreadable shell");
      return format(commands);
    });
  } finally {
    nesting--;
  }
}

/** The commands in `src`, or null when it cannot be read (the parse or the walk threw: deep nesting). */
export function scanResult(src: string): ScannedCommand[] | null {
  try {
    return read(src);
  } catch {
    return null;
  }
}

/** Scan `src` into simple commands with quoted strings blanked, heredocs captured, and comments removed. */
export const scan = (src: string): ScannedCommand[] => scanResult(src) ?? [];

/** Return the executable code of a shell fragment (quoted text as `""`, heredocs and comments dropped). */
export const codeOf = (src: string): string => format(scan(src));
