// The glyph sets of the look features: a tool's icon and a call status's mark, in Nerd Font icons, plain Unicode or
// nothing. One reader and one table, so cards, headers and concise rows draw the same marks.
import { ACTIVITY } from "../format/display.mjs";
export function glyphSet(options) {
    const v = options.toolGlyphs;
    return v === "unicode" || v === "none" ? v : "nerd";
}
const STATUS = {
    ok: "✓",
    error: "✗",
    running: "⋯",
    interrupted: "⊘",
};
const UNICODE_TOOL = {
    Bash: "$",
    Read: "≡",
    Grep: "🔍",
    Glob: "🔍",
    Edit: "✎",
    Write: "✎",
    NotebookEdit: "✎",
    MultiEdit: "✎",
    WebFetch: "⊕",
    WebSearch: "⊕",
    Agent: "⇶",
    Task: "⇶",
};
const nerdTool = (name) => ACTIVITY[name]?.[0] ?? (name.startsWith("mcp__") ? "" : "");
const unicodeTool = (name) => UNICODE_TOOL[name] ?? (name.startsWith("mcp__") ? "⚙" : "•");
export function glyphs(set) {
    switch (set) {
        case "nerd":
            return { tool: nerdTool, status: (s) => STATUS[s] };
        case "unicode":
            return { tool: unicodeTool, status: (s) => STATUS[s] };
        case "none":
            return { tool: () => "", status: () => "" };
        default: {
            const never = set;
            return never;
        }
    }
}
