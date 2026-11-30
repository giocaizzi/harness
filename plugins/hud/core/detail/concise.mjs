// One row per tool call for the concise level: clock, status glyph, tool, intent and elapsed time.
import { cut, plain } from "../look/text.mjs";
const INTENT_CELLS = 80;
const SEPARATOR = { text: " · ", dim: true };
function statusTone(status) {
    switch (status) {
        case "ok":
            return "success";
        case "error":
            return "error";
        case "running":
            return "claude";
        case "interrupted":
            return "warning";
        default: {
            const unreachable = status;
            return unreachable;
        }
    }
}
export function conciseLine(row) {
    const parts = [];
    if (row.clock)
        parts.push([{ text: row.clock, dim: true }]);
    if (row.glyph)
        parts.push([{ text: row.glyph, tone: statusTone(row.status) }]);
    if (row.tool)
        parts.push([{ text: row.tool, bold: true }]);
    const intent = cut([{ text: row.intent }], INTENT_CELLS);
    if (plain(intent))
        parts.push([...intent]);
    if (row.elapsed)
        parts.push([{ text: row.elapsed, dim: true }]);
    // Without a glyph the status still reads in words.
    if (!row.glyph && (row.status === "error" || row.status === "interrupted"))
        parts.push([
            row.status === "error"
                ? { text: "failed", tone: "error" }
                : { text: "interrupted", tone: "warning" },
        ]);
    return parts.flatMap((part, i) => (i === 0 ? part : [SEPARATOR, ...part]));
}
