const WARNING = /^warn|deprecated/i;
const ERROR = /error|failed|failure/i;
export function noticeLine(text, command) {
    const out = [];
    if (WARNING.test(text)) {
        out.push({ text: "Warning: ", tone: "warning", bold: true }, { text: text.replace(/^warning:\s*/i, "") });
    }
    else if (ERROR.test(text)) {
        out.push({ text: "Error: ", tone: "error", bold: true }, { text: text.replace(/^error:\s*/i, "") });
    }
    else {
        out.push({ text: "※ ", dim: true }, { text, dim: true });
    }
    const name = command?.replace(/^\//, "");
    if (name)
        out.push({ text: ` /${name}`, tone: "suggestion" });
    return out;
}
