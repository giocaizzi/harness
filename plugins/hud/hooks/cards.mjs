// Tool cards: a tool call drawn as a framed card (or a compact block) from the shared render model, in place of the
// engine's row. The card holds the output, so the ToolResult row draws nothing. Off, or off the terminal, the engine's
// own rows draw (and tools.mjs's row hook after them).
import { atom, read } from "claude-code";
import { card, cardRows, compact, frame } from "../core/cards/card.mjs";
import { callStatus, lineText } from "./look-ui.mjs";
import { cardSettings } from "../core/cards/settings.mjs";
import { generic } from "../core/cards/generic.mjs";
import { describe } from "../core/headers/describe.mjs";
import { headerSettings } from "../core/headers/settings.mjs";
import { diffRows } from "../core/diff/rows.mjs";
import { diffSettings } from "../core/diff/settings.mjs";
import { glyphSet, glyphs } from "../core/look/glyphs.mjs";
import { fit } from "../core/look/text.mjs";
import { cardsDrawn } from "../core/detail/settings.mjs";
import { levelOf } from "./detail-level.mjs";
import { focusView } from "./view-mode.mjs";

// Elapsed ms of finished calls, when each call started (epoch ms) and the tool running now; tools.mjs writes them.
const calls = atom({ plugin: "hud", key: "calls" }, {});
const starts = atom({ plugin: "hud", key: "starts" }, {});
const activity = atom({ plugin: "hud", key: "activity" }, null);

// The ToolUse ids whose card this feature drew, oldest first; only their ToolResult draws nothing.
const DRAWN_MAX = 500;
const drawn = new Set();
function markDrawn(id) {
  if (typeof id !== "string") return;
  drawn.delete(id);
  drawn.add(id);
  if (drawn.size > DRAWN_MAX) drawn.delete(drawn.values().next().value);
}

let tick;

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
    status: callStatus(p),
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

// The card as one truncating row per layout line, at the row's full width.
const drawCard = (ui, c, f, columns) =>
  ui.Box({
    flexDirection: "column",
    marginTop: 1,
    ...(c.fill ? { backgroundColor: c.fill } : {}),
    children: cardRows(c, f, columns).map((l) => lineText(ui, l)),
  });

// A compact block, each line fit to the row so a shrinkable path keeps its file name.
const drawBlock = (ui, lines, columns) =>
  ui.Box({
    flexDirection: "column",
    marginTop: 1,
    children: lines.map((l) => lineText(ui, fit(l, columns))),
  });

// Cards draw on the terminal unless `toolCards` is off or the level (the setting, or /tools for the session) is
// `grouped`, which leaves every row and group to the engine.
async function cardsOff($, e, options, enabled) {
  return e.surface !== "terminal" || !cardsDrawn(await levelOf($, options), enabled);
}

export function registerCards(on, options) {
  const cfg = cardSettings(options);
  const diffs = diffSettings(options);
  const headers = headerSettings(options);
  const marks = glyphs(glyphSet(options));
  // A tree built without throwing: the call's card is drawn, so its ToolResult has nothing left to show.
  const drew = (e, tree) => {
    markDrawn(e.props.tool_use_id);
    return tree;
  };

  on("ui.render", { component: "ToolUse" }, async ($, e, next) => {
    if (await cardsOff($, e, options, cfg.enabled)) return next(e);
    const ui = $.ui.resolve(e);
    const call = await callOf($, e.props);
    const columns = e.viewport?.columns ?? 80;
    const home = (await $.env.get("HOME")) ?? (await $.env.get("USERPROFILE")) ?? null;
    const ctx = {
      cwd: await $.session.cwd().catch(() => null),
      glyphs: marks,
      home,
      commandMeta: headers.commandMeta,
      pathStyle: headers.pathStyle,
      // A command's own colours stand down under the monochrome switches, like the markdown look; else the palette
      // `toolOutputColor` picks (`ansi16` or `full`).
      outputColor:
        options.colour !== false && !(await $.env.get("NO_COLOR")) ? headers.outputColor : false,
    };
    const d = (headers.enabled ? describe(call, ctx) : null) ?? generic(call, ctx);
    const hunks = d.patch?.length ? d.patch : null;

    if (hunks && !diffs.enabled) {
      // The engine draws the diff; the header is a compact block above it, never framed.
      return drew(
        e,
        ui.Box({
          flexDirection: "column",
          children: [
            drawBlock(ui, compact({ ...d, sections: [] }, call, cfg, marks), columns),
            ui.Code({ source: unified(hunks), format: "diff", path: d.path }),
          ],
        }),
      );
    }
    if (!d.framed) return drew(e, drawBlock(ui, compact(d, call, cfg, marks), columns));
    const c = card(d, call, cfg, marks);
    // The diff rows bound themselves (diffHunks, diffRows), so they join the card after its own collapsing.
    const full = hunks
      ? { ...c, sections: [...c.sections, { rows: diffRows(hunks, diffs) }] }
      : c;
    return drew(e, drawCard(ui, full, frame(cfg.border), columns));
  }).catch(($, e, next) => next(e));

  on("ui.render", { component: "ToolResult" }, async ($, e, next) => {
    if (await cardsOff($, e, options, cfg.enabled)) return next(e);
    if (!drawn.has(e.props.tool_use_id)) return next(e);
    return $.ui.resolve(e).Box({});
  }).catch(($, e, next) => next(e));

  // The cards hold each call, so a group unfolds on the terminal; in the focus view the engine's summary line stays.
  on("ui.render", { component: "ToolGroup" }, async ($, e, next) => {
    if (await cardsOff($, e, options, cfg.enabled)) return next(e);
    if (await focusView($)) return next(e);
    return next({ ...e, props: { ...e.props, isExpanded: true } });
  }).catch(($, e, next) => next(e));
}

// While a tool runs, redraw each second so a running card's time moves; not at all with cards off.
export function startCards($, options) {
  tick?.cancel();
  tick = undefined;
  if (!cardSettings(options).enabled) return;
  tick = $.clock.every(1000, async () => {
    if ((await read($, activity)) !== null) $.ui.invalidate("ui.render");
  });
}
