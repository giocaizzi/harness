// The card of any tool with no header of its own: its name, what its input asks (one dim row) and its output.
import { isRecord } from "../look/record.mjs";
import type { PathStyle } from "../headers/settings.mjs";
import { colourRows, type OutputPalette } from "../look/sgr.mjs";
import { rows } from "../look/text.mjs";
import type {
  Described,
  Glyphs,
  Line,
  Section,
  ToolCall,
} from "../look/types.mjs";

// What a header knows beyond the call. `home`, `commandMeta`, `pathStyle` and `outputColor` are optional: absent, a header draws as
// it did before them (paths relative to `cwd`, the Bash command as written).
export interface DescribeContext {
  readonly cwd: string | null;
  readonly glyphs: Glyphs;
  readonly home?: string | null;
  readonly commandMeta?: boolean;
  readonly pathStyle?: PathStyle;
  // Keep the SGR colours of a command's output in this palette (look/sgr.mts); absent or false, the output is plain.
  readonly outputColor?: OutputPalette | false;
}

// The input fields that say what a call is about, in the order they are tried.
const INTENT_KEYS = [
  "description",
  "command",
  "file_path",
  "path",
  "pattern",
  "url",
  "query",
  "prompt",
];

const JSON_MAX = 120;

function json(v: unknown, space?: number): string {
  try {
    return JSON.stringify(v, null, space) || "";
  } catch {
    return "";
  }
}

function intentOf(input: unknown): string {
  if (isRecord(input)) {
    for (const key of INTENT_KEYS) {
      const v = input[key];
      if (typeof v === "string" && v.trim()) return rows(v)[0] ?? "";
    }
  }
  const text = json(input);
  return text.length > JSON_MAX ? `${text.slice(0, JSON_MAX - 1)}…` : text;
}

const toLines = (
  text: string,
  tone?: "error",
  colour: OutputPalette | false = false,
): Line[] =>
  colour
    ? colourRows(text, tone, colour)
    : rows(text).map((t) => [tone ? { text: t, tone } : { text: t }]);

function outputRows(output: unknown, colour: OutputPalette | false): Line[] {
  if (typeof output === "string") return toLines(output, undefined, colour);
  if (
    isRecord(output) &&
    (typeof output.stdout === "string" || typeof output.stderr === "string")
  ) {
    return [
      ...toLines(
        typeof output.stdout === "string" ? output.stdout : "",
        undefined,
        colour,
      ),
      ...toLines(
        typeof output.stderr === "string" ? output.stderr : "",
        "error",
        colour,
      ),
    ];
  }
  return toLines(json(output, 2));
}

export function generic(call: ToolCall, ctx: DescribeContext): Described {
  const icon = ctx.glyphs.tool(call.tool);
  const intent = intentOf(call.input);
  const sections: Section[] = [
    { rows: [[{ text: intent, dim: true }]], keep: "head" },
  ];
  if (call.output !== undefined) {
    sections.push({
      label: "Output",
      rows: outputRows(call.output, ctx.outputColor ?? false),
      keep: "tail",
    });
  }
  return {
    framed: true,
    title: [
      {
        text: icon ? `${icon} ${call.tool}` : call.tool,
        tone: "claude",
        bold: true,
      },
    ],
    intent,
    stats: [],
    sections,
  };
}
