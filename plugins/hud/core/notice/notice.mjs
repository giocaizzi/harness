const WARNING = /^\s*(warning|warn)\b[:\s]\s*/i;
const ERROR = /^\s*(error|err)\b[:\s]\s*/i;
export function noticeLine(text, command) {
    const out = [];
    if (WARNING.test(text)) {
        out.push({ text: "Warning: ", tone: "warning", bold: true }, { text: text.replace(WARNING, "") });
    }
    else if (ERROR.test(text)) {
        out.push({ text: "Error: ", tone: "error", bold: true }, { text: text.replace(ERROR, "") });
    }
    else {
        out.push({ text: "※ ", dim: true }, { text, dim: true });
    }
    const name = command?.replace(/^\//, "");
    if (name)
        out.push({ text: ` /${name}`, tone: "suggestion" });
    return out;
}
