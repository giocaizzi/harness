// Bash and Read headers.
import { rows } from "../look/text.mjs";
import type { Described, Line, Section, ToolCall } from "../look/types.mjs";
import {
  accent,
  dim,
  errorSection,
  field,
  num,
  plural,
  rel,
  text,
  textRows,
} from "./common.mjs";

// Bash: the command, then its output (stdout, stderr in the error tone) once there is some.
export function bash(call: ToolCall, glyph: string): Described {
  const command = text(call.input, "command") ?? "";
  const [first = "", ...rest] = rows(command);
  const head: Line[] = [
    [{ text: glyph ? `${glyph} ${first}` : first }],
    ...rest.map((t): Line => [{ text: t }]),
  ];
  const sections: Section[] = [{ rows: head, keep: "head" }];
  const out: Line[] = [
    ...textRows(text(call.output, "stdout") ?? ""),
    ...textRows(text(call.output, "stderr") ?? "", "error"),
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
export function read(call: ToolCall, cwd: string | null): Described {
  const path = rel(text(call.input, "file_path") ?? "", cwd);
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
    title: [accent("Read"), { text: " " + path }],
    intent: path,
    stats,
    sections: errorSection(call.output),
  };
}
