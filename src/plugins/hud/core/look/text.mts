// Pure text helpers the look features share: terminal cell widths, cutting a Line to a width, and turning tool
// output into printable rows.
import { cellWidth } from "../markup.mjs";
import type { Line, Span } from "./types.mjs";

export const plain = (line: Line): string => line.map((s) => s.text).join("");

export const width = (line: Line): number => cellWidth(plain(line));

// The line cut to `max` cells, its last cell an ellipsis when anything was cut.
export function cut(line: Line, max: number): Line {
  if (max <= 0) return [];
  if (width(line) <= max) return line;
  const out: Span[] = [];
  let room = max - 1;
  for (const span of line) {
    let text = "";
    for (const ch of span.text) {
      const w = cellWidth(ch);
      if (w > room) break;
      text += ch;
      room -= w;
    }
    if (text) out.push({ ...span, text });
    if (text !== span.text) {
      out.push({ ...span, text: "…" });
      break;
    }
  }
  return out;
}

// ANSI escapes, OSC sequences and other control characters a Text refuses (C0, DEL and C1).
const CONTROL =
  /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|[\x00-\x08\x0b-\x1f\x7f-\x9f]/g;

// One line of text a Text accepts: escapes and control characters dropped, tabs and newlines as spaces.
export const clean = (text: string): string =>
  text.replace(/[\t\n]/g, " ").replace(CONTROL, "");

// Printable rows of a tool's text output: escapes and control characters dropped, tabs as two spaces, trailing
// blank rows removed.
export function rows(text: string): string[] {
  const out = text.replace(CONTROL, "").replace(/\t/g, "  ").split("\n");
  while (out.length && !out[out.length - 1]?.trim()) out.pop();
  return out;
}
