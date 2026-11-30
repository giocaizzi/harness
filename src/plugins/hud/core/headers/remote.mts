// Agent (Task), WebFetch and WebSearch headers: framed, the result text as the body.
import type { Described, Line, Section, ToolCall } from "../look/types.mjs";
import {
  bold,
  dim,
  errorSection,
  field,
  isRecord,
  lead,
  text,
  textRows,
} from "./common.mjs";

// The subagent's report: its hand-back text, else its text content blocks.
function agentText(output: unknown): string | null {
  const report = text(field(output, "handbackReport"), "text");
  if (report !== null) return report;
  const content = field(output, "content");
  if (!Array.isArray(content)) return null;
  const parts = content.flatMap((c) => {
    const t = text(c, "text");
    return t === null ? [] : [t];
  });
  return parts.length ? parts.join("\n\n") : null;
}

export function agent(call: ToolCall, glyph: string): Described {
  const description = text(call.input, "description") ?? "";
  const sections: Section[] = [];
  if (description) sections.push({ rows: [[dim(description)]], keep: "head" });
  const result = agentText(call.output);
  const body = result === null ? [] : textRows(result);
  if (body.length) sections.push({ label: "Result", rows: body, keep: "tail" });
  else sections.push(...errorSection(call.output, "Result"));
  return {
    framed: true,
    title: [
      ...lead(glyph),
      bold("Task:"),
      { text: " " + (text(call.input, "subagent_type") ?? "agent") },
    ],
    intent: description,
    stats: [],
    sections,
  };
}

export function webFetch(call: ToolCall, glyph: string): Described {
  const url = text(call.input, "url") ?? "";
  const result = text(call.output, "result");
  return {
    framed: true,
    title: [...lead(glyph), bold("Fetch:"), { text: " " + url }],
    intent: url,
    stats: [],
    sections: bodySection(call.output, result === null ? [] : textRows(result)),
  };
}

// WebSearch results are blocks of {title, url} hits or plain text.
function searchRows(output: unknown): Line[] {
  const results = field(output, "results");
  if (!Array.isArray(results)) return [];
  const out: Line[] = [];
  for (const r of results) {
    if (typeof r === "string") {
      out.push(...textRows(r));
      continue;
    }
    const hits = field(r, "content");
    if (!Array.isArray(hits)) continue;
    for (const h of hits) {
      if (!isRecord(h)) continue;
      const title = text(h, "title");
      const url = text(h, "url");
      if (title) out.push([{ text: title }]);
      if (url) out.push([dim("  " + url)]);
    }
  }
  return out;
}

export function webSearch(call: ToolCall, glyph: string): Described {
  const query = text(call.input, "query") ?? "";
  return {
    framed: true,
    title: [...lead(glyph), bold("Search:"), { text: " " + query }],
    intent: query,
    stats: [],
    sections: bodySection(call.output, searchRows(call.output)),
  };
}

function bodySection(output: unknown, body: readonly Line[]): Section[] {
  if (typeof output === "string") return errorSection(output);
  return body.length ? [{ rows: body, keep: "head" }] : [];
}
