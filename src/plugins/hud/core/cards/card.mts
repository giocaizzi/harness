// The tool card render model: what a call shows as a framed card (or a compact unframed block), as plain Lines the
// adapter draws. `cardRows` lays a card out as Lines at a fixed width, the one layout the adapter draws; `cardLines` is
// its plain text, which the golden tests read.
import { duration } from "../format/display.mjs";
import { cut, plain, width } from "../look/text.mjs";
import type {
  CallStatus,
  Described,
  Glyphs,
  Line,
  Span,
  Tone,
  ToolCall,
} from "../look/types.mjs";
import type { Border, CardSettings } from "./settings.mjs";

export interface Frame {
  readonly tl: string;
  readonly tr: string;
  readonly bl: string;
  readonly br: string;
  readonly h: string;
  readonly v: string;
  readonly lt: string;
  readonly rt: string;
}

const FRAMES: Record<Border, Frame> = {
  round: {
    tl: "╭",
    tr: "╮",
    bl: "╰",
    br: "╯",
    h: "─",
    v: "│",
    lt: "├",
    rt: "┤",
  },
  single: {
    tl: "┌",
    tr: "┐",
    bl: "└",
    br: "┘",
    h: "─",
    v: "│",
    lt: "├",
    rt: "┤",
  },
  bold: {
    tl: "┏",
    tr: "┓",
    bl: "┗",
    br: "┛",
    h: "━",
    v: "┃",
    lt: "┣",
    rt: "┫",
  },
  double: {
    tl: "╔",
    tr: "╗",
    bl: "╚",
    br: "╝",
    h: "═",
    v: "║",
    lt: "╠",
    rt: "╣",
  },
};

export const frame = (border: Border): Frame => FRAMES[border];

// At most `max` rows: the rest are dropped from the far end and counted in one dim row.
export function collapse(
  rows: readonly Line[],
  keep: "head" | "tail",
  max: number,
): Line[] {
  if (rows.length <= max) return [...rows];
  const dropped = rows.length - max;
  const noun = dropped === 1 ? "line" : "lines";
  if (keep === "tail") {
    const marker: Line = [
      { text: `… ${String(dropped)} earlier ${noun}`, dim: true },
    ];
    return [marker, ...rows.slice(rows.length - max)];
  }
  const marker: Line = [
    { text: `… ${String(dropped)} more ${noun}`, dim: true },
  ];
  return [...rows.slice(0, max), marker];
}

export interface Card {
  readonly tone: Tone;
  readonly fill?: Tone;
  readonly top: Line;
  readonly sections: readonly {
    readonly label?: string;
    readonly rows: readonly Line[];
  }[];
  readonly bottom: Line;
}

const TONE: Record<CallStatus, Tone> = {
  error: "error",
  interrupted: "warning",
  running: "claude",
  ok: "subtle",
};

const FILL: Record<CallStatus, Tone> = {
  running: "userMessageBackground",
  ok: "bashMessageBackgroundColor",
  error: "memoryBackgroundColor",
  interrupted: "memoryBackgroundColor",
};

// The title, then its stats after a space.
const heading = (d: Described): Line =>
  d.stats.length ? [...d.title, { text: " " }, ...d.stats] : d.title;

// Elapsed time, once known; a running call shows it from its first second on.
function timing(call: ToolCall): Line {
  const ms = call.elapsedMs;
  if (ms === null || (call.status === "running" && ms < 1000)) return [];
  return [{ text: `⏱ ${duration(ms)}`, dim: true }];
}

export function card(d: Described, call: ToolCall, cfg: CardSettings): Card {
  const sections = d.sections.map((s) => ({
    ...(s.label === undefined ? {} : { label: s.label }),
    rows: collapse(s.rows, s.keep, cfg.rows),
  }));
  return {
    tone: TONE[call.status],
    ...(cfg.fill ? { fill: FILL[call.status] } : {}),
    top: heading(d),
    sections,
    bottom: timing(call),
  };
}

const STATUS_TONE: Record<CallStatus, Tone> = {
  ok: "success",
  error: "error",
  running: "claude",
  interrupted: "warning",
};

// An unframed block: one row of status, title and stats, then the sections' rows.
export function compact(
  d: Described,
  call: ToolCall,
  cfg: CardSettings,
  glyphs: Glyphs,
): Line[] {
  const mark = glyphs.status(call.status);
  const first: Span[] = mark
    ? [{ text: mark, tone: STATUS_TONE[call.status] }, { text: " " }]
    : [];
  const out: Line[] = [[...first, ...heading(d)]];
  for (const s of d.sections) {
    if (s.label) out.push([{ text: s.label, dim: true }]);
    out.push(...collapse(s.rows, s.keep, cfg.rows));
  }
  return out;
}

// An edge of the frame `size` cells wide: corner, hairline, the label (keeping its own tones), hairline to the far
// corner. Edges and borders take the card's tone.
function edge(
  left: string,
  right: string,
  label: Line,
  f: Frame,
  size: number,
  tone: Tone,
): Line {
  if (!label.length)
    return [{ text: left + f.h.repeat(Math.max(0, size - 2)) + right, tone }];
  const cutLabel = cut(label, Math.max(0, size - 8));
  const fill = Math.max(1, size - 7 - width(cutLabel));
  return [
    { text: `${left}${f.h.repeat(3)} `, tone },
    ...cutLabel,
    { text: ` ${f.h.repeat(fill)}${right}`, tone },
  ];
}

function body(line: Line, f: Frame, size: number, tone: Tone): Line {
  const inner = Math.max(0, size - 4);
  const text = cut(line, inner);
  return [
    { text: `${f.v} `, tone },
    ...text,
    { text: `${" ".repeat(inner - width(text))} ${f.v}`, tone },
  ];
}

// The card as Lines, each exactly `size` cells wide.
export function cardRows(c: Card, f: Frame, size: number): Line[] {
  const out = [edge(f.tl, f.tr, c.top, f, size, c.tone)];
  c.sections.forEach((s, i) => {
    if (s.label !== undefined || i > 0) {
      out.push(
        edge(f.lt, f.rt, s.label ? [{ text: s.label }] : [], f, size, c.tone),
      );
    }
    for (const row of s.rows) out.push(body(row, f, size, c.tone));
  });
  out.push(edge(f.bl, f.br, c.bottom, f, size, c.tone));
  return out;
}

// The card laid out as text in `size` cells.
export const cardLines = (c: Card, f: Frame, size: number): string[] =>
  cardRows(c, f, size).map((l) => plain(l));
