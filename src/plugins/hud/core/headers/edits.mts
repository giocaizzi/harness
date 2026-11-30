// Edit, MultiEdit, Write and NotebookEdit headers: framed, titled with the file's path. An edit's diff is drawn from
// `patch` (by the diff gutter feature or the card), so it has no sections of its own.
import type { DescribeContext } from "../cards/generic.mjs";
import { rows } from "../look/text.mjs";
import type { Described, Hunk, Line, ToolCall } from "../look/types.mjs";
import {
  bold,
  dim,
  errorSection,
  field,
  hunks,
  lead,
  plural,
  rel,
  text,
} from "./common.mjs";
import { pathTitle } from "./paths.mjs";

// The card collapses to at most 200 rows (the largest `toolCardRows`), so no more are built.
const SHOWN = 200;

function plusMinus(patch: readonly Hunk[]): Line {
  let added = 0;
  let removed = 0;
  for (const h of patch)
    for (const l of h.lines) {
      if (l.startsWith("+")) added++;
      else if (l.startsWith("-")) removed++;
    }
  return [
    dim("⟨"),
    { text: `+${String(added)}`, tone: "success" },
    dim("/"),
    { text: `-${String(removed)}`, tone: "error" },
    dim("⟩"),
  ];
}

const pathOf = (call: ToolCall, key: string): string =>
  text(call.input, key) ?? text(call.output, "filePath") ?? "";

export function edit(
  call: ToolCall,
  glyph: string,
  ctx: DescribeContext,
): Described {
  const path = pathOf(call, "file_path");
  const patch = hunks(field(call.output, "structuredPatch"));
  return {
    framed: true,
    title: [
      ...lead(glyph),
      bold("Edit:"),
      { text: " " },
      ...pathTitle(path, ctx),
    ],
    intent: rel(path, ctx.cwd),
    stats: patch ? plusMinus(patch) : [],
    sections: errorSection(call.output),
    ...(patch ? { patch } : {}),
    path,
  };
}

export function write(
  call: ToolCall,
  glyph: string,
  ctx: DescribeContext,
): Described {
  const path = pathOf(call, "file_path");
  const content =
    text(call.output, "content") ?? text(call.input, "content") ?? null;
  const patch = hunks(field(call.output, "structuredPatch"));
  const created = text(call.output, "type") !== "update";
  const lines = content === null ? [] : rows(content);
  const digits = String(Math.min(lines.length, SHOWN)).length;
  const body: Line[] = created
    ? lines
        .slice(0, SHOWN)
        .map((t, i): Line => [
          dim(String(i + 1).padStart(digits)),
          dim("│"),
          { text: t },
        ])
    : [];
  return {
    framed: true,
    title: [
      ...lead(glyph),
      bold("Write:"),
      { text: " " },
      ...pathTitle(path, ctx),
    ],
    intent: rel(path, ctx.cwd),
    stats: content === null ? [] : [dim(plural(lines.length, "line", "lines"))],
    sections:
      typeof call.output === "string"
        ? errorSection(call.output)
        : body.length
          ? [{ rows: body, keep: "head" }]
          : [],
    ...(!created && patch ? { patch } : {}),
    path,
  };
}

export function notebook(
  call: ToolCall,
  glyph: string,
  ctx: DescribeContext,
): Described {
  const path = pathOf(call, "notebook_path");
  return {
    framed: true,
    title: [
      ...lead(glyph),
      bold("Notebook:"),
      { text: " " },
      ...pathTitle(path, ctx),
    ],
    intent: rel(path, ctx.cwd),
    stats: [],
    sections: errorSection(call.output),
    path,
  };
}
