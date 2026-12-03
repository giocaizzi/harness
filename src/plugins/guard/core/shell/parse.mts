// The guard's one shared shell parse entry point (pure: no I/O).
//
// unbash is a tolerant bash parser, but on input it rejects (PowerShell `do { ... } until (...)`, zsh's `for i (a b)
// cmd`, an empty `then;`) it may drop what follows the error. parseShell resynchronises: it parses, and from the first
// error parses the remainder again as a further fragment (skipping one token when the error is at the fragment's start),
// so no text is left unread: commands after or inside the foreign syntax are still seen. Each fragment's positions are relative to its own slice; add `offset` to index `src`.
//
// Failure: parse throwing (a RangeError on deep nesting, should unbash ever raise one), or more than RESYNC_LIMIT
// fragments once PARSE_BUDGET characters were parsed (a short script with many foreign lines may resume more), returns
// null. Callers
// treat null as unreadable: opaque for risk rules, no match for deny checks.
// Cost: each fragment parses only the text after the previous one, so the total work is linear in the source
// (bounded by RESYNC_LIMIT parses or PARSE_BUDGET characters). Results are memoized by source.

import {
  parse,
  type ParsedScript,
  type Script,
} from "../vendor/unbash/parser.mjs";

// A fragment owns the text from `offset` to `end`: a command its AST holds at or past `end` (recovered after an error)
// is read again by the next fragment, so readers skip it. `skip` is the token rejected at `end`, if any.
export interface Fragment {
  offset: number;
  end: number;
  script: Script;
  skip?: { pos: number; text: string };
}
export interface Parsed {
  fragments: Fragment[];
  skipped: { pos: number; text: string }[];
}

export const RESYNC_LIMIT = 32;
const PARSE_BUDGET = 256 * 1024;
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
  let parsed = 0;
  for (;;) {
    if (parses++ >= RESYNC_LIMIT && parsed > PARSE_BUDGET) {
      return null;
    }
    const rest = src.slice(at);
    parsed += rest.length;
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
    const fragment: Fragment = { offset: at, end: Infinity, script };
    fragments.push(fragment);
    // Resume at the first error outside a statement the parser closed: what follows it may be dropped from this
    // fragment's AST (`for i (a b) rm -rf ~/x`, `then; rm …`), so it is parsed again rather than skipped. An error
    // inside a closed statement (`x=(`) was recovered there; then the text after the last statement is read next.
    // Only a token the parser rejects at the very start of a fragment is skipped (PowerShell's `do`, a stray `)` or
    // `fi`), and it is kept as a command of its own.
    const closed = script.commands.filter((c) => c.end > c.pos);
    const open = errors
      .map((e) => e.pos)
      .filter((p) => !closed.some((c) => c.pos <= p && p < c.end));
    const resume = open.length
      ? Math.min(...open)
      : Math.max(0, ...closed.map((c) => c.end));
    if (errors.length === 0 || resume >= rest.trimEnd().length) {
      return { fragments, skipped };
    }
    if (resume > 0) {
      at += resume;
      fragment.end = at;
      continue;
    }
    const lead = /^\s*/.exec(rest)?.[0].length ?? 0;
    const unexpected = errors
      .map((e) => /^unexpected token '(.+)'$/.exec(e.message)?.[1])
      .find((t) => t !== undefined && rest.startsWith(t, lead));
    const token = unexpected ?? rest.slice(lead, lead + 1);
    fragment.end = at + lead;
    fragment.skip = { pos: at + lead, text: token };
    skipped.push(fragment.skip);
    at += lead + Math.max(token.length, 1);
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
