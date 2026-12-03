// The guard's one shared shell parse entry point (pure: no I/O).
//
// unbash is a tolerant bash parser, but on some non-bash input (PowerShell `do { ... } until (...)`,
// `foreach (...) { ... }`) it stops early and drops the rest. parseShell resynchronises: it parses, finds where the
// parser gave up, skips one token and parses the remainder as a further fragment, so commands after the foreign
// syntax are still seen. Each fragment's positions are relative to its own slice; add `offset` to index `src`.
//
// Failure: parse throwing (a RangeError on deep nesting, should unbash ever raise one) or more than RESYNC_LIMIT fragments returns null. Callers
// treat null as unreadable: opaque for risk rules, no match for deny checks.
// Cost: each fragment parses only the text after the previous one, so the total work is linear in the source
// (bounded by RESYNC_LIMIT parses). Results are memoized by source.

import {
  parse,
  type ParsedScript,
  type Script,
} from "../vendor/unbash/parser.mjs";

export interface Fragment {
  offset: number;
  script: Script;
}
export interface Parsed {
  fragments: Fragment[];
  skipped: { pos: number; text: string }[];
}

export const RESYNC_LIMIT = 32;
const MEMO_LIMIT = 200;
const memo = new Map<string, Parsed | null>();

// zsh's `=(cmd)` is a process substitution and unbash reads bash only: where a parse fails at the `(` of a word-initial
// `=(`, the `=` becomes `$` (same length, so positions hold) and the source is parsed again. Returns the `(` position.
function zshSubstitution(
  text: string,
  errors: readonly { pos: number }[],
  at: number,
): number {
  return (
    errors
      .map((e) => at + e.pos)
      .find(
        (p) =>
          text[p] === "(" &&
          text[p - 1] === "=" &&
          (p === 1 || /[\s;&|(]/.test(text[p - 2] ?? "")),
      ) ?? -1
  );
}

function parseUncached(original: string): Parsed | null {
  let src = original;
  let fragments: Fragment[] = [];
  let skipped: Parsed["skipped"] = [];
  let at = 0;
  let parses = 0;
  for (;;) {
    if (parses++ >= RESYNC_LIMIT) {
      return null;
    }
    const rest = src.slice(at);
    const script: ParsedScript = parse(rest);
    const errors = script.errors ?? [];
    const zsh = zshSubstitution(src, errors, at);
    if (zsh >= 0) {
      src = `${src.slice(0, zsh - 1)}$${src.slice(zsh)}`;
      fragments = [];
      skipped = [];
      at = 0;
      continue;
    }
    fragments.push({ offset: at, script });
    let resume = 0;
    for (const statement of script.commands) {
      resume = Math.max(resume, statement.end);
    }
    for (const error of errors) {
      resume = Math.max(resume, error.pos);
    }
    if (errors.length === 0 || resume >= rest.trimEnd().length) {
      return { fragments, skipped };
    }
    const token =
      /^[^\s;]+/.exec(rest.slice(resume))?.[0] ?? rest[resume] ?? "";
    skipped.push({ pos: at + resume, text: token });
    at += resume + Math.max(token.length, 1);
  }
}

export function parseShell(src: string): Parsed | null {
  if (memo.has(src)) {
    return memo.get(src) ?? null;
  }
  let result: Parsed | null;
  try {
    result = parseUncached(src);
  } catch {
    result = null;
  }
  if (memo.size >= MEMO_LIMIT) {
    memo.clear();
  }
  memo.set(src, result);
  return result;
}
