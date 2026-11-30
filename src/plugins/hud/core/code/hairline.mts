// The hairlines that stand in for a code fence's lines: `╌╌ ts ╌╌╌…` above the code and a plain `╌╌╌…` below it.
import { cut, plain, width as cells } from "../look/text.mjs";
import type { Line, Tone } from "../look/types.mjs";

const H = "╌";
// The fallback for a font without the symbol glyphs (toolGlyphs: none).
const PLAIN = "-";

export function hairline(
  language: string,
  width: number,
  ascii = false,
  tone: Tone = "subtle",
): { readonly top: Line; readonly bottom: Line } {
  const h = ascii ? PLAIN : H;
  const room = Math.max(0, Math.floor(width));
  const label: Line = language ? [{ text: `${h}${h} ${language} ` }] : [];
  // A label wider than the room is cut, so the top never outgrows the bottom.
  const head = plain(cut(label, room));
  const text = head + h.repeat(Math.max(0, room - cells([{ text: head }])));
  return {
    top: [{ text, tone }],
    bottom: [{ text: h.repeat(room), tone }],
  };
}
