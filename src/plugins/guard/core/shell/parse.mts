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

function parseUncached(src: string): Parsed | null {
  const fragments: Fragment[] = [];
  const skipped: Parsed["skipped"] = [];
  let at = 0;
  for (;;) {
    if (fragments.length >= RESYNC_LIMIT) {
      return null;
    }
    const rest = src.slice(at);
    const script: ParsedScript = parse(rest);
    fragments.push({ offset: at, script });
    const errors = script.errors ?? [];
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
