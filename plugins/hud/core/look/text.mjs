// Pure text helpers the look features share: terminal cell widths, cutting a Line to a width, and turning tool
// output into printable rows.
import { cellWidth } from "../markup.mjs";
export const plain = (line) => line.map((s) => s.text).join("");
export const width = (line) => cellWidth(plain(line));
// The line cut to `max` cells, its last cell an ellipsis when anything was cut.
export function cut(line, max) {
    if (max <= 0)
        return [];
    if (width(line) <= max)
        return line;
    const out = [];
    let room = max - 1;
    for (const span of line) {
        let text = "";
        for (const ch of span.text) {
            const w = cellWidth(ch);
            if (w > room)
                break;
            text += ch;
            room -= w;
        }
        if (text)
            out.push({ ...span, text });
        if (text !== span.text) {
            out.push({ ...span, text: "…" });
            break;
        }
    }
    return out;
}
// The line in `max` cells: its `shrink` spans lose cells from their left first (an ellipsis in their place), then
// what is still too wide is cut at the end, before a `keep` tail when that tail fits.
export function fit(line, max) {
    let over = width(line) - max;
    if (over <= 0)
        return line;
    const out = line.map((span) => {
        if (over <= 0 || !span.shrink)
            return span;
        const chars = Array.from(span.text);
        let dropped = 0;
        let i = 0;
        while (i < chars.length && dropped < over + 1)
            dropped += cellWidth(chars[i++] ?? "");
        if (dropped <= 1)
            return span;
        over -= dropped - 1;
        return { ...span, text: "…" + chars.slice(i).join("") };
    });
    const at = out.findIndex((span) => span.keep);
    const tail = at < 0 ? [] : out.slice(at);
    const room = max - width(tail);
    if (at < 0 || room < 2 || width(out) <= max)
        return cut(out, max);
    return [...cut(out.slice(0, at), room), ...tail];
}
// ANSI escapes, OSC sequences and other control characters a Text refuses (C0, DEL and C1).
export const CONTROL = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|[\x00-\x08\x0b-\x1f\x7f-\x9f]/g;
// One line of text a Text accepts: escapes and control characters dropped, tabs and newlines as spaces.
export const clean = (text) => text.replace(/[\t\n]/g, " ").replace(CONTROL, "");
// Printable rows of a tool's text output: escapes and control characters dropped, tabs as two spaces, trailing
// blank rows removed.
export function rows(text) {
    const out = text.replace(CONTROL, "").replace(/\t/g, "  ").split("\n");
    while (out.length && !out[out.length - 1]?.trim())
        out.pop();
    return out;
}
