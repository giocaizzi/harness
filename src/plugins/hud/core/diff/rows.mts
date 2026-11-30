// An edit's hunks as OMP diff rows: a line-number gutter, +/- markers, backgrounds on changed lines and word marks on
// a lone removed/added pair.
import type { Hunk, Line, Span, Tone } from "../look/types.mjs";
import { wordSegments } from "./words.mjs";
import type { Segment } from "./words.mjs";

interface Entry {
  readonly kind: "context" | "removed" | "added";
  readonly text: string;
}

interface Row {
  readonly hunk: number;
  readonly kind: Entry["kind"] | "gap";
  // The line number shown (old for removed, new for the others); null for a gap.
  readonly num: number | null;
  readonly segments: readonly Segment[];
}

const KIND: Record<string, Entry["kind"] | undefined> = {
  " ": "context",
  "-": "removed",
  "+": "added",
};

// Patch lines as entries; the "\ No newline at end of file" notes and unknown prefixes are not rows.
function entries(hunk: Hunk): Entry[] {
  const out: Entry[] = [];
  for (const line of hunk.lines) {
    const kind = KIND[line.slice(0, 1)];
    if (kind) out.push({ kind, text: line.slice(1).replace(/\t/g, "  ") });
  }
  return out;
}

function isBlank(row: Row | undefined): boolean {
  return !!row && row.segments.every((seg) => seg.text.trim() === "");
}

function hunkRows(hunk: Hunk, index: number): Row[] {
  const list = entries(hunk);
  const out: Row[] = [];
  let oldNo = hunk.oldStart;
  let newNo = hunk.newStart;
  const kindAt = (i: number): Entry["kind"] | undefined => list[i]?.kind;
  for (let i = 0; i < list.length; i++) {
    const entry = list[i];
    if (!entry) continue;
    const whole = [{ text: entry.text, marked: false }];
    if (entry.kind === "context") {
      out.push({ hunk: index, kind: "context", num: newNo++, segments: whole });
      oldNo++;
    } else if (entry.kind === "removed") {
      const next = list[i + 1];
      const lone =
        next?.kind === "added" &&
        kindAt(i - 1) !== "removed" &&
        kindAt(i + 2) !== "added";
      const words = next && lone ? wordSegments(entry.text, next.text) : null;
      out.push({
        hunk: index,
        kind: "removed",
        num: oldNo++,
        segments: words ? words.removed : whole,
      });
      if (words && next) {
        out.push({
          hunk: index,
          kind: "added",
          num: newNo++,
          segments: words.added,
        });
        i++;
      }
    } else {
      out.push({ hunk: index, kind: "added", num: newNo++, segments: whole });
    }
  }
  // A blank context line closing a hunk is padding, not code: a numbered empty row would only look like a bug.
  while (out.at(-1)?.kind === "context" && isBlank(out.at(-1))) out.pop();
  return out;
}

const SIGN: Record<Entry["kind"], { tone: Tone; bg?: Tone; mark: Tone }> = {
  context: { tone: "inactive", mark: "diffAdded" },
  removed: { tone: "error", bg: "diffRemoved", mark: "diffRemovedWord" },
  added: { tone: "success", bg: "diffAdded", mark: "diffAddedWord" },
};

// The text of a changed line: each leading space is a dim `·`, the segments keep their backgrounds.
function body(row: Row, bg: Tone | undefined, mark: Tone): Span[] {
  const spans: Span[] = [];
  let leading = row.kind !== "context";
  for (const seg of row.segments) {
    const background = seg.marked ? mark : bg;
    let text = seg.text;
    if (leading) {
      const spaces = text.length - text.trimStart().length;
      for (let n = 0; n < spaces; n++) {
        spans.push({
          text: "·",
          dim: true,
          ...(background ? { bg: background } : {}),
        });
      }
      text = text.slice(spaces);
      if (text) leading = false;
    }
    if (text) spans.push({ text, ...(background ? { bg: background } : {}) });
  }
  return spans;
}

function render(row: Row, g: number): Line {
  if (row.kind === "gap") return [{ text: "⋮".padStart(g), dim: true }];
  const { tone, bg, mark } = SIGN[row.kind];
  const sign =
    row.kind === "context"
      ? String(row.num)
      : row.kind === "removed"
        ? `-${String(row.num)}`
        : "+";
  return [
    { text: sign.padStart(g), tone },
    { text: "│", tone: "subtle" },
    ...body(row, bg, mark),
  ];
}

// At most `hunks` hunks and `rows` rows are drawn, then one dim row counts the content rows left out.
export function diffRows(
  hunks: readonly Hunk[],
  cfg: { readonly hunks: number; readonly rows: number },
): Line[] {
  const all: Row[] = [];
  hunks.forEach((hunk, index) => {
    const own = hunkRows(hunk, index);
    if (own.length === 0) return;
    if (all.length > 0)
      all.push({ hunk: index, kind: "gap", num: null, segments: [] });
    all.push(...own);
  });
  const shown = all.filter((row) => row.hunk < cfg.hunks).slice(0, cfg.rows);
  const highest = Math.max(0, ...shown.map((row) => row.num ?? 0));
  const g = Math.max(3, String(highest).length) + 1;
  const lines = shown.map((row) => render(row, g));
  const content = (rows: readonly Row[]) =>
    rows.filter((row) => row.kind !== "gap").length;
  const left = content(all) - content(shown);
  if (left > 0)
    lines.push([
      {
        text: `… ${String(left)} more line${left === 1 ? "" : "s"}`,
        dim: true,
      },
    ]);
  return lines;
}
