// An info notice as one row: a warning or an error leads with a bold label, anything else with a dim `※`; the
// slash command the notice carries follows in the suggestion tone.
import type { Line, Span } from "../look/types.mjs";

const WARNING = /^warn|deprecated/i;
const ERROR = /error|failed|failure/i;

export function noticeLine(text: string, command: string | null): Line {
  const out: Span[] = [];
  if (WARNING.test(text)) {
    out.push(
      { text: "Warning: ", tone: "warning", bold: true },
      { text: text.replace(/^warning:\s*/i, "") },
    );
  } else if (ERROR.test(text)) {
    out.push(
      { text: "Error: ", tone: "error", bold: true },
      { text: text.replace(/^error:\s*/i, "") },
    );
  } else {
    out.push({ text: "※ ", dim: true }, { text, dim: true });
  }
  const name = command?.replace(/^\//, "");
  if (name) out.push({ text: ` /${name}`, tone: "suggestion" });
  return out;
}
