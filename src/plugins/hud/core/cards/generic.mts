// The card of any tool with no header of its own: its name, what its input asks (one dim row) and its output.
import { isRecord } from "../look/record.mjs";
import type { PathStyle } from "../headers/settings.mjs";
import { rows } from "../look/text.mjs";
import type {
  Described,
  Glyphs,
  Line,
  Section,
  ToolCall,
} from "../look/types.mjs";

// What a header knows beyond the call. `home`, `commandMeta` and `pathStyle` are optional: absent, a header draws as
// it did before them (paths relative to `cwd`, the Bash command as written).
export interface DescribeContext {
  readonly cwd: string | null;
  readonly glyphs: Glyphs;
  readonly home?: string | null;
  readonly commandMeta?: boolean;
  readonly pathStyle?: PathStyle;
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

const toLines = (text: string, tone?: "error"): Line[] =>
  rows(text).map((t) => [tone ? { text: t, tone } : { text: t }]);

function outputRows(output: unknown): Line[] {
  if (typeof output === "string") return toLines(output);
  if (
    isRecord(output) &&
    (typeof output.stdout === "string" || typeof output.stderr === "string")
  ) {
    return [
      ...toLines(typeof output.stdout === "string" ? output.stdout : ""),
      ...toLines(
        typeof output.stderr === "string" ? output.stderr : "",
        "error",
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
      rows: outputRows(call.output),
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
