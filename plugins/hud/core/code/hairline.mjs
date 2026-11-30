// The hairlines that stand in for a code fence's lines: `╌╌ ts ╌╌╌…` above the code and a plain `╌╌╌…` below it.
import { cut, plain, width as cells } from "../look/text.mjs";
const H = "╌";
// The fallback for a font without the symbol glyphs (toolGlyphs: none).
const PLAIN = "-";
export function hairline(language, width, ascii = false) {
    const h = ascii ? PLAIN : H;
    const room = Math.max(0, Math.floor(width));
    const label = language ? [{ text: `${h}${h} ${language} ` }] : [];
    // A label wider than the room is cut, so the top never outgrows the bottom.
    const head = plain(cut(label, room));
    const text = head + h.repeat(Math.max(0, room - cells([{ text: head }])));
    return {
        top: [{ text, tone: "subtle" }],
        bottom: [{ text: h.repeat(room), tone: "subtle" }],
    };
}
