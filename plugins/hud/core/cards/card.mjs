// The tool card render model: what a call shows as a framed card (or a compact unframed block), as plain Lines the
// adapter draws. `cardRows` lays a card out as Lines at a fixed width, the one layout the adapter draws; `cardLines` is
// its plain text, which the golden tests read.
import { duration } from "../format/display.mjs";
import { num } from "../headers/common.mjs";
import { fit, plain, width } from "../look/text.mjs";
const FRAMES = {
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
export const frame = (border) => FRAMES[border];
// At most `max` rows: the rest are dropped from the far end and counted in one dim row.
export function collapse(rows, keep, max) {
    if (rows.length <= max)
        return [...rows];
    const dropped = rows.length - max;
    const noun = dropped === 1 ? "line" : "lines";
    if (keep === "tail") {
        const marker = [
            { text: `… ${String(dropped)} earlier ${noun}`, dim: true },
        ];
        return [marker, ...rows.slice(rows.length - max)];
    }
    const marker = [
        { text: `… ${String(dropped)} more ${noun}`, dim: true },
    ];
    return [...rows.slice(0, max), marker];
}
// With `colors` the finished frame is `inactive` (the OMP palette), else `subtle`.
const tones = (colors) => ({
    error: "error",
    interrupted: "warning",
    running: "claude",
    ok: colors ? "inactive" : "subtle",
});
const fills = (colors) => ({
    running: colors ? "userMessageBackgroundHover" : "userMessageBackground",
    ok: "bashMessageBackgroundColor",
    error: "memoryBackgroundColor",
    interrupted: "memoryBackgroundColor",
});
// A line's spans with neither a tone nor a raw colour take `tone`; the others keep theirs.
const tint = (line, tone) => line.map((sp) => sp.tone === undefined && sp.fg === undefined ? { ...sp, tone } : sp);
// The title, then its stats after a space.
const heading = (d) => d.stats.length ? [...d.title, { text: " " }, ...d.stats] : d.title;
const STATUS_TONE = {
    ok: "success",
    error: "error",
    running: "claude",
    interrupted: "warning",
};
// A timeout limit: whole minutes as `2m`, whole seconds under a minute as `45s`, else as a duration.
export function limitText(ms) {
    if (ms % 60_000 === 0)
        return `${String(ms / 60_000)}m`;
    if (ms < 60_000 && ms % 1000 === 0)
        return `${String(ms / 1000)}s`;
    return duration(ms);
}
// The tools whose input `timeout` is in milliseconds; another tool's (an MCP server's, often seconds) is not shown.
const MS_TIMEOUT = new Set(["Bash"]);
// Elapsed time, once known (a running call shows it from its first second on), over the call's timeout when the
// settings ask for it and a Bash input carries one.
function timing(call, cfg) {
    const ms = call.elapsedMs;
    if (ms === null || (call.status === "running" && ms < 1000))
        return [];
    const limit = cfg.timeout && MS_TIMEOUT.has(call.tool)
        ? num(call.input, "timeout")
        : null;
    const over = limit !== null && limit > 0 ? `/${limitText(limit)}` : "";
    return [{ text: `⏱ ${duration(ms)}${over}`, dim: true }];
}
const MARK_WORD = {
    error: "failed",
    interrupted: "interrupted",
    running: "",
    ok: "",
};
// The card of a call. With a neutral fail frame, a failed or interrupted call keeps the ok tone and opens its top
// with the status mark in the status tone; with `state` the frame takes the status tone, as before.
export function card(d, call, cfg, glyphs) {
    const neutral = cfg.failFrame === "neutral" &&
        (call.status === "error" || call.status === "interrupted");
    // With no glyphs to draw (the `none` set) the mark is a word, so a failed card still shows it failed.
    const mark = neutral && glyphs
        ? glyphs.status(call.status) || MARK_WORD[call.status]
        : "";
    const heads = cfg.colors ? { ...d, title: tint(d.title, "claude") } : d;
    const top = mark
        ? [
            { text: mark, tone: STATUS_TONE[call.status] },
            { text: " " },
            ...heading(heads),
        ]
        : heading(heads);
    const sections = d.sections.map((s) => {
        const rows = collapse(s.rows, s.keep, cfg.rows);
        return {
            ...(s.label === undefined ? {} : { label: s.label }),
            rows: cfg.colors && s.label !== undefined
                ? rows.map((row) => tint(row, "inactive"))
                : rows,
        };
    });
    const TONE = tones(cfg.colors);
    return {
        tone: neutral ? TONE.ok : TONE[call.status],
        ...(cfg.fill ? { fill: fills(cfg.colors)[call.status] } : {}),
        ...(cfg.colors ? { labelTone: "permission" } : {}),
        top,
        sections,
        bottom: timing(call, cfg),
    };
}
// An unframed block: one row of status, title and stats, then the sections' rows.
export function compact(d, call, cfg, glyphs) {
    const mark = glyphs.status(call.status);
    const first = mark
        ? [{ text: mark, tone: STATUS_TONE[call.status] }, { text: " " }]
        : [];
    const out = [[...first, ...heading(d)]];
    for (const s of d.sections) {
        if (s.label)
            out.push([{ text: s.label, dim: true }]);
        out.push(...collapse(s.rows, s.keep, cfg.rows));
    }
    return out;
}
// An edge of the frame `size` cells wide: corner, hairline, the label (keeping its own tones; shrinkable spans shrink before it is cut), hairline to the far
// corner. Edges and borders take the card's tone.
function edge(left, right, label, f, size, tone) {
    if (!label.length)
        return [{ text: left + f.h.repeat(Math.max(0, size - 2)) + right, tone }];
    const cutLabel = fit(label, Math.max(0, size - 8));
    const fill = Math.max(1, size - 7 - width(cutLabel));
    return [
        { text: `${left}${f.h.repeat(3)} `, tone },
        ...cutLabel,
        { text: ` ${f.h.repeat(fill)}${right}`, tone },
    ];
}
function body(line, f, size, tone) {
    const inner = Math.max(0, size - 4);
    const text = fit(line, inner);
    return [
        { text: `${f.v} `, tone },
        ...text,
        { text: `${" ".repeat(inner - width(text))} ${f.v}`, tone },
    ];
}
// The card as Lines, each exactly `size` cells wide.
export function cardRows(c, f, size) {
    const out = [edge(f.tl, f.tr, c.top, f, size, c.tone)];
    c.sections.forEach((s, i) => {
        if (s.label !== undefined || i > 0) {
            out.push(edge(f.lt, f.rt, s.label
                ? [
                    {
                        text: s.label,
                        ...(c.labelTone ? { tone: c.labelTone } : {}),
                    },
                ]
                : [], f, size, c.tone));
        }
        for (const row of s.rows)
            out.push(body(row, f, size, c.tone));
    });
    out.push(edge(f.bl, f.br, c.bottom, f, size, c.tone));
    return out;
}
// The card laid out as text in `size` cells.
export const cardLines = (c, f, size) => cardRows(c, f, size).map((l) => plain(l));
