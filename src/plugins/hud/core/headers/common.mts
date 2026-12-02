// Small helpers the per-tool headers share: narrowing `unknown` tool input and output, paths relative to the
// session's cwd, and the few spans every title is built from.
import { isRecord } from "../look/record.mjs";
import { colourRows, type OutputPalette } from "../look/sgr.mjs";
import { rows } from "../look/text.mjs";
import type { Hunk, Line, Section, Span } from "../look/types.mjs";

export { isRecord };

export const field = (v: unknown, key: string): unknown =>
  isRecord(v) ? v[key] : undefined;

export function text(v: unknown, key: string): string | null {
  const value = field(v, key);
  return typeof value === "string" ? value : null;
}

export function num(v: unknown, key: string): number | null {
  const value = field(v, key);
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

// The path shown relative to the cwd when it lies under it.
export function rel(path: string, cwd: string | null): string {
  if (cwd === null || cwd === "") return path;
  const root = cwd.replace(/[\\/]+$/, "");
  return path.startsWith(root + "/") || path.startsWith(root + "\\")
    ? path.slice(root.length + 1)
    : path;
}

export const plural = (n: number, one: string, many: string): string =>
  `${String(n)} ${n === 1 ? one : many}`;

// The tool's glyph and the space after it; nothing for the `none` glyph set.
export const lead = (glyph: string): Span[] =>
  glyph ? [{ text: glyph + " " }] : [];

// The bold, accent-coloured label of an unframed header (`Read`, `Grep:`).
export const accent = (label: string): Span => ({
  text: label,
  bold: true,
  tone: "claude",
});

export const bold = (label: string): Span => ({ text: label, bold: true });

export const dim = (s: string): Span => ({ text: s, dim: true });

// Output rows; with a `colour` palette the output's own SGR colours are kept (look/sgr.mts), `tone` as the base.
export const textRows = (
  s: string,
  tone?: Span["tone"],
  colour: OutputPalette | false = false,
): Line[] =>
  colour
    ? colourRows(s, tone, colour)
    : rows(s).map((t) => (tone ? [{ text: t, tone }] : [{ text: t }]));

// An errored call's output is its message as a string.
export function errorSection(output: unknown, label?: string): Section[] {
  if (typeof output !== "string") return [];
  const body = textRows(output, "error");
  if (!body.length) return [];
  return [
    label === undefined
      ? { rows: body, keep: "head" }
      : { label, rows: body, keep: "tail" },
  ];
}

// A structuredPatch validated into hunks; null when it is not one.
export function hunks(v: unknown): Hunk[] | null {
  if (!Array.isArray(v)) return null;
  const out: Hunk[] = [];
  for (const h of v) {
    const oldStart = num(h, "oldStart");
    const oldLines = num(h, "oldLines");
    const newStart = num(h, "newStart");
    const newLines = num(h, "newLines");
    const lines = field(h, "lines");
    if (
      oldStart === null ||
      oldLines === null ||
      newStart === null ||
      newLines === null ||
      !Array.isArray(lines)
    )
      return null;
    const strings: string[] = [];
    for (const l of lines) {
      if (typeof l !== "string") return null;
      strings.push(l);
    }
    out.push({ oldStart, oldLines, newStart, newLines, lines: strings });
  }
  return out;
}
