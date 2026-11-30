// Bash and Read headers.
import type { DescribeContext } from "../cards/generic.mjs";
import { rows } from "../look/text.mjs";
import type { Described, Line, Section, ToolCall } from "../look/types.mjs";
import {
  accent,
  dim,
  errorSection,
  field,
  lead,
  num,
  plural,
  rel,
  text,
  textRows,
} from "./common.mjs";
import { annotate, exitMeta } from "./command.mjs";
import { pathTitle } from "./paths.mjs";

// Bash: the command, then its output (stdout, stderr in the error tone) once there is some.
export function bash(
  call: ToolCall,
  glyph: string,
  ctx: DescribeContext,
): Described {
  const command = text(call.input, "command") ?? "";
  const [first = "", ...rest] = rows(command);
  const head: Line[] = [
    [{ text: glyph ? `${glyph} ${first}` : first }],
    ...rest.map((t): Line => [{ text: t }]),
  ];
  if (ctx.commandMeta === true) {
    // Annotated from the printable rows, so the card measures the text it draws.
    const annotated = annotate(rows(command).join("\n"));
    if (annotated) head[0] = [...lead(glyph), ...annotated];
    const meta = exitMeta(call);
    // The exit and time stay whole at narrow widths; the command is cut instead.
    if (meta.length && head[0])
      head[0] = [
        ...head[0],
        ...[{ text: "  " }, ...meta].map((m) => ({ ...m, keep: true })),
      ];
  }
  const sections: Section[] = [{ rows: head, keep: "head" }];
  const colour = ctx.outputColor === true;
  const out: Line[] = [
    ...textRows(text(call.output, "stdout") ?? "", undefined, colour),
    ...textRows(text(call.output, "stderr") ?? "", "error", colour),
  ];
  if (field(call.output, "interrupted") === true)
    out.push([dim("interrupted")]);
  if (out.length) sections.push({ label: "Output", rows: out, keep: "tail" });
  else sections.push(...errorSection(call.output, "Output"));
  return {
    framed: true,
    title: [{ text: text(call.input, "description") ?? "Bash" }],
    intent: command,
    stats: [],
    sections,
  };
}

// Read: one unframed row, a line count when the output says so, the error text when it failed.
export function read(call: ToolCall, ctx: DescribeContext): Described {
  const full = text(call.input, "file_path") ?? "";
  const path = rel(full, ctx.cwd);
  const file = field(call.output, "file");
  const count = num(file, "numLines");
  const start = num(file, "startLine");
  const total = num(file, "totalLines");
  let stats: Line = [];
  if (field(call.output, "type") === "text" && count !== null) {
    const label =
      start !== null && total !== null && (start > 1 || count < total)
        ? `lines ${String(start)}-${String(start + count - 1)}`
        : plural(count, "line", "lines");
    stats = [dim(label)];
  }
  return {
    framed: false,
    title: [accent("Read"), { text: " " }, ...pathTitle(full, ctx)],
    intent: path,
    stats,
    sections: errorSection(call.output),
  };
}
