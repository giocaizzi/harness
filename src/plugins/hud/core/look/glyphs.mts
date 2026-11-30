// The glyph sets of the look features: a tool's icon and a call status's mark, in Nerd Font icons, plain Unicode or
// nothing. One reader and one table, so cards, headers and concise rows draw the same marks.
import { ACTIVITY } from "../format/display.mjs";
import type { CallStatus, Glyphs } from "./types.mjs";

export type GlyphSet = "nerd" | "unicode" | "none";

export function glyphSet(options: Readonly<Record<string, unknown>>): GlyphSet {
  const v = options.toolGlyphs;
  return v === "unicode" || v === "none" ? v : "nerd";
}

const STATUS: Record<CallStatus, string> = {
  ok: "✓",
  error: "✗",
  running: "⋯",
  interrupted: "⊘",
};

const UNICODE_TOOL: Record<string, string> = {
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

const nerdTool = (name: string): string =>
  ACTIVITY[name]?.[0] ?? (name.startsWith("mcp__") ? "" : "");

const unicodeTool = (name: string): string =>
  UNICODE_TOOL[name] ?? (name.startsWith("mcp__") ? "⚙" : "•");

export function glyphs(set: GlyphSet): Glyphs {
  switch (set) {
    case "nerd":
      return { tool: nerdTool, status: (s) => STATUS[s] };
    case "unicode":
      return { tool: unicodeTool, status: (s) => STATUS[s] };
    case "none":
      return { tool: () => "", status: () => "" };
    default: {
      const never: never = set;
      return never;
    }
  }
}
