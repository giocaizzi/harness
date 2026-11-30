// Tool cards: a tool call drawn as a framed card (or a compact block) from the shared render model, in place of the
// engine's row. The card holds the output, so the ToolResult row draws nothing. Off, or off the terminal, the engine's
// own rows draw (and tools.mjs's row hook after them).
import { atom, read } from "claude-code";
import { card, compact, frame } from "../core/cards/card.mjs";
import { cut } from "../core/look/text.mjs";
import { cardSettings } from "../core/cards/settings.mjs";
import { generic } from "../core/cards/generic.mjs";
import { describe } from "../core/headers/describe.mjs";
import { headerSettings } from "../core/headers/settings.mjs";
import { diffRows } from "../core/diff/rows.mjs";
import { diffSettings } from "../core/diff/settings.mjs";
import { glyphSet, glyphs } from "../core/look/glyphs.mjs";

// Elapsed ms of finished calls, when each call started (epoch ms) and the tool running now; tools.mjs writes them.
const calls = atom({ plugin: "hud", key: "calls" }, {});
const starts = atom({ plugin: "hud", key: "starts" }, {});
const activity = atom({ plugin: "hud", key: "activity" }, null);

// A hairline longer than any terminal; its Box clips it to the room that is left.
const HAIRLINE = 512;

let tick;

function statusOf(p) {
  if (p.isErrored) return "error";
  if (p.isInterrupted) return "interrupted";
  if (p.isRunning) return "running";
  return "ok";
}

async function callOf($, p) {
  const id = p.tool_use_id;
  const startedAt = (await read($, starts))[id] ?? null;
  const done = (await read($, calls))[id];
  const elapsedMs =
    done ??
    (p.isRunning && startedAt !== null
      ? (await $.clock.now()) - startedAt
      : null);
  return {
    tool: p.tool,
    input: p.input,
    output: p.output,
    status: statusOf(p),
    elapsedMs,
    startedAt,
  };
}

// The hunks as unified text, for the engine's own diff drawing.
const unified = (hunks) =>
  hunks
    .map(
      (h) =>
        `@@ -${h.oldStart},${h.oldLines} +${h.newStart},${h.newLines} @@\n${h.lines.join("\n")}`,
    )
    .join("\n");

// One Span as a Text; only the props the span sets are passed.
function spanText({ Text }, s) {
  const props = { children: [s.text] };
  if (s.tone) props.color = s.tone;
  if (s.bg) props.backgroundColor = s.bg;
  if (s.bold) props.bold = true;
  if (s.dim) props.dimColor = true;
  if (s.italic) props.italic = true;
  if (s.underline) props.underline = true;
  return Text(props);
}

// One Line as a single truncating Text of spans.
const lineText = (ui, line, extra = {}) =>
  ui.Text({
    wrap: "truncate-end",
    ...extra,
    children: line.length ? line.map((s) => spanText(ui, s)) : [" "],
  });

// An edge or divider: `left ─── label ───…─ right`. The hairline Box takes what the label leaves.
// The label is cut to the room first, so the edge stays one row; the hairline grows from nothing into what is left.
function edge(ui, f, left, right, label, tone, room) {
  const { Box, Text } = ui;
  const hair = Box({
    width: 0,
    flexGrow: 1,
    height: 1,
    overflow: "hidden",
    children: [Text({ color: tone, children: [f.h.repeat(HAIRLINE)] })],
  });
  if (!label.length)
    return Box({
      flexDirection: "row",
      children: [
        Text({ color: tone, children: [left] }),
        hair,
        Text({ color: tone, children: [right] }),
      ],
    });
  return Box({
    flexDirection: "row",
    children: [
      Text({ color: tone, children: [`${left}${f.h.repeat(3)}`] }),
      Text({ children: [" "] }),
      Box({ flexShrink: 0, children: [lineText(ui, cut(label, room))] }),
      Text({ color: tone, children: [" "] }),
      hair,
      Text({ color: tone, children: [right] }),
    ],
  });
}

function contentRow(ui, f, line, tone) {
  const { Box, Text } = ui;
  return Box({
    flexDirection: "row",
    children: [
      Text({ color: tone, children: [`${f.v} `] }),
      Box({ flexGrow: 1, flexShrink: 1, children: [lineText(ui, line)] }),
      Text({ color: tone, children: [` ${f.v}`] }),
    ],
  });
}

function drawCard(ui, c, f, room) {
  const children = [edge(ui, f, f.tl, f.tr, c.top, c.tone, room)];
  c.sections.forEach((s, i) => {
    if (s.label !== undefined || i > 0)
      children.push(
        edge(ui, f, f.lt, f.rt, s.label ? [{ text: s.label }] : [], c.tone, room),
      );
    for (const row of s.rows) children.push(contentRow(ui, f, row, c.tone));
  });
  children.push(edge(ui, f, f.bl, f.br, c.bottom, c.tone, room));
  return ui.Box({
    flexDirection: "column",
    marginTop: 1,
    ...(c.fill ? { backgroundColor: c.fill } : {}),
    children,
  });
}

const drawBlock = (ui, lines) =>
  ui.Box({
    flexDirection: "column",
    marginTop: 1,
    children: lines.map((l) => lineText(ui, l)),
  });

export function registerCards(on, options) {
  const cfg = cardSettings(options);
  const diffs = diffSettings(options);
  const headers = headerSettings(options).enabled;
  const marks = glyphs(glyphSet(options));

  on("ui.render", { component: "ToolUse" }, async ($, e, next) => {
    if (e.surface !== "terminal" || !cfg.enabled) return next(e);
    const ui = $.ui.resolve(e);
    const call = await callOf($, e.props);
    const ctx = { cwd: await $.session.cwd().catch(() => null), glyphs: marks };
    const d = (headers ? describe(call, ctx) : null) ?? generic(call, ctx);
    const hunks = d.patch?.length ? d.patch : null;

    if (hunks && !diffs.enabled) {
      // The engine draws the diff; the header is a compact block above it, never framed.
      return ui.Box({
        flexDirection: "column",
        children: [
          drawBlock(ui, compact({ ...d, sections: [] }, call, cfg, marks)),
          ui.Code({ source: unified(hunks), format: "diff", path: d.path }),
        ],
      });
    }
    if (!d.framed) return drawBlock(ui, compact(d, call, cfg, marks));
    const c = card(d, call, cfg);
    // The diff rows bound themselves (diffHunks, diffRows), so they join the card after its own collapsing.
    const full = hunks
      ? { ...c, sections: [...c.sections, { rows: diffRows(hunks, diffs) }] }
      : c;
    // The label leaves room for the corners, the `─── ` lead and a few cells of hairline.
    return drawCard(ui, full, frame(cfg.border), Math.max(10, (e.viewport?.columns ?? 80) - 12));
  }).catch(($, e, next) => next(e));

  on("ui.render", { component: "ToolResult" }, async ($, e, next) => {
    if (e.surface !== "terminal" || !cfg.enabled) return next(e);
    return $.ui.resolve(e).Box({});
  }).catch(($, e, next) => next(e));
}

// While a tool runs, redraw each second so a running card's time moves.
export function startCards($) {
  tick?.cancel();
  tick = $.clock.every(1000, async () => {
    if ((await read($, activity)) !== null) $.ui.invalidate("ui.render");
  });
}
