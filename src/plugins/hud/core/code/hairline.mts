// The hairlines that stand in for a code fence's lines: `╌╌ ts ╌╌╌…` above the code and a plain `╌╌╌…` below it.
import { cut, plain, width as cells } from "../look/text.mjs";
import type { Line } from "../look/types.mjs";

const H = "╌";

export function hairline(
  language: string,
  width: number,
): { readonly top: Line; readonly bottom: Line } {
  const room = Math.max(0, Math.floor(width));
  const label: Line = language ? [{ text: `${H}${H} ${language} ` }] : [];
  // A label wider than the room is cut, so the top never outgrows the bottom.
  const head = plain(cut(label, room));
  const text = head + H.repeat(Math.max(0, room - cells([{ text: head }])));
  return {
    top: [{ text, tone: "subtle" }],
    bottom: [{ text: H.repeat(room), tone: "subtle" }],
  };
}
