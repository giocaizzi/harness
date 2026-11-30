// An info notice as one row: a leading Warning or Error label (only a leading one) makes it a warning or an error, with a bold label; anything else leads with a bold label, anything else with a dim `※`; the
// slash command the notice carries follows in the suggestion tone.
import type { Line, Span } from "../look/types.mjs";

const WARNING = /^\s*(warning|warn)\b[:\s]\s*/i;
const ERROR = /^\s*(error|err)\b[:\s]\s*/i;

export function noticeLine(text: string, command: string | null): Line {
  const out: Span[] = [];
  if (WARNING.test(text)) {
    out.push(
      { text: "Warning: ", tone: "warning", bold: true },
      { text: text.replace(WARNING, "") },
    );
  } else if (ERROR.test(text)) {
    out.push(
      { text: "Error: ", tone: "error", bold: true },
      { text: text.replace(ERROR, "") },
    );
  } else {
    out.push({ text: "※ ", dim: true }, { text, dim: true });
  }
  const name = command?.replace(/^\//, "");
  if (name) out.push({ text: ` /${name}`, tone: "suggestion" });
  return out;
}
