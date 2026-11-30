// The shared contract of the look features (tool cards, tool detail, tool headers, diff gutter, markdown, code
// frame, notices): plain data a Claude Code mod hook draws as Text rows. Colours are theme keys, so the person's theme
// (hud's Catppuccin one, or any other) decides them.

// The theme keys the look features paint with (Claude Code's theme tokens).
export type Tone =
  | "claude"
  | "text"
  | "subtle"
  | "inactive"
  | "suggestion"
  | "permission"
  | "remember"
  | "planMode"
  | "success"
  | "error"
  | "warning"
  | "merged"
  | "diffAdded"
  | "diffRemoved"
  | "diffAddedWord"
  | "diffRemovedWord"
  | "userMessageBackground"
  | "userMessageBackgroundHover"
  | "bashMessageBackgroundColor"
  | "memoryBackgroundColor";

// A colour a tool's own output asked for (`toolOutputColor`), never a theme key: `ansi256(n)` (the 16 ANSI colours as 0-15, so the terminal's palette draws them) or
// `#rrggbb`, built by look/sgr.mts from validated numbers only.
export type RawColor = `ansi256(${string})` | `#${string}`;

// A run of text in one style; the adapter draws it as one Text.
export interface Span {
  readonly text: string;
  readonly tone?: Tone;
  // Drawn in place of `tone` when set.
  readonly fg?: RawColor;
  readonly bg?: Tone;
  readonly bold?: boolean;
  readonly dim?: boolean;
  readonly italic?: boolean;
  readonly underline?: boolean;
  // When the line is too wide, this span loses cells from its left (`…/dir/`) before the line is cut at its end.
  readonly shrink?: boolean;
  // Kept whole when the line is cut: the spans before it are cut instead (a failed command's `exit N · time`).
  readonly keep?: boolean;
}

// One terminal row.
export type Line = readonly Span[];

export type CallStatus = "running" | "ok" | "error" | "interrupted";

// What a tool call's row knows: the ToolUse props plus the timing hud records at tool.call.
export interface ToolCall {
  readonly tool: string;
  readonly input: unknown;
  readonly output: unknown;
  readonly status: CallStatus;
  readonly elapsedMs: number | null;
  readonly startedAt: number | null;
}

// One hunk of an edit, as Claude Code's Edit result carries it (`structuredPatch`).
export interface Hunk {
  readonly oldStart: number;
  readonly oldLines: number;
  readonly newStart: number;
  readonly newLines: number;
  readonly lines: readonly string[];
}

// A block of a card's body; `keep` says which end stays when it is collapsed (the tail of a command's output, the
// head of a file).
export interface Section {
  readonly label?: string;
  readonly rows: readonly Line[];
  readonly keep: "head" | "tail";
}

// What a tool call shows, from the tool headers feature (or the generic fallback): drawn as a framed card or a
// compact block, or as one concise row from `intent`.
export interface Described {
  readonly framed: boolean;
  readonly title: Line;
  readonly intent: string;
  readonly stats: Line;
  readonly sections: readonly Section[];
  readonly patch?: readonly Hunk[];
  readonly path?: string;
}

// The glyphs of one glyph set (look/glyphs.mts): a tool's icon and a call status's mark.
export interface Glyphs {
  readonly tool: (name: string) => string;
  readonly status: (status: CallStatus) => string;
}
