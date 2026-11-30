// The tool card render model: what a call shows as a framed card (or a compact unframed block), as plain Lines the
// adapter draws. `cardLines` lays a card out as text at a fixed width; the adapter draws with flex boxes instead, so
// this is the reference the golden tests read.
import { duration } from "../format/display.mjs";
import { cut, plain, width } from "../look/text.mjs";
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
const TONE = {
    error: "error",
    interrupted: "warning",
    running: "claude",
    ok: "subtle",
};
const FILL = {
    running: "userMessageBackground",
    ok: "bashMessageBackgroundColor",
    error: "memoryBackgroundColor",
    interrupted: "memoryBackgroundColor",
};
// The title, then its stats after a space.
const heading = (d) => d.stats.length ? [...d.title, { text: " " }, ...d.stats] : d.title;
// Elapsed time, once known; a running call shows it from its first second on.
function timing(call) {
    const ms = call.elapsedMs;
    if (ms === null || (call.status === "running" && ms < 1000))
        return [];
    return [{ text: `⏱ ${duration(ms)}`, dim: true }];
}
export function card(d, call, cfg) {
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
const STATUS_TONE = {
    ok: "success",
    error: "error",
    running: "claude",
    interrupted: "warning",
};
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
// An edge of the frame `width` cells wide: corner, hairline, the label, hairline to the far corner.
function edge(left, right, label, f, size) {
    if (!label.length)
        return left + f.h.repeat(Math.max(0, size - 2)) + right;
    const text = plain(cut(label, Math.max(0, size - 8)));
    const fill = Math.max(1, size - 7 - width([{ text }]));
    return `${left}${f.h.repeat(3)} ${text} ${f.h.repeat(fill)}${right}`;
}
function body(line, f, size) {
    const inner = Math.max(0, size - 4);
    const text = plain(cut(line, inner));
    return `${f.v} ${text}${" ".repeat(inner - width([{ text }]))} ${f.v}`;
}
// The card laid out as text in `size` cells.
export function cardLines(c, f, size) {
    const out = [edge(f.tl, f.tr, c.top, f, size)];
    c.sections.forEach((s, i) => {
        if (s.label !== undefined || i > 0) {
            out.push(edge(f.lt, f.rt, s.label ? [{ text: s.label }] : [], f, size));
        }
        for (const row of s.rows)
            out.push(body(row, f, size));
    });
    out.push(edge(f.bl, f.br, c.bottom, f, size));
    return out;
}
