// OMP-style annotation of a one-line Bash command: the program in the accent, flags subtle, quoted words green, pipes
// as arrows, `2>&1` as `+err`, and a trailing `head`/`tail` as `↑ first N` / `↓ last N`. Pure text work.
import { duration } from "../format/display.mjs";
import { field } from "./common.mjs";
const OPS = ["|&", "||", "&&", "|", ";"];
// The index of the quote that closes the one at `from`, or -1.
function closing(s, from) {
    const q = s.charAt(from);
    for (let i = from + 1; i < s.length; i++) {
        const c = s.charAt(i);
        if (c === "\\" && q === '"')
            i++;
        else if (c === q)
            return i;
    }
    return -1;
}
// Words keep their quotes as written; null when a quote is left open.
function tokenize(command) {
    const out = [];
    let word = "";
    let quoted = false;
    let inWord = false;
    const flush = () => {
        if (inWord)
            out.push({ text: word, quoted });
        word = "";
        quoted = false;
        inWord = false;
    };
    let i = 0;
    while (i < command.length) {
        const c = command.charAt(i);
        if (c === "'" || c === '"') {
            const end = closing(command, i);
            if (end < 0)
                return null;
            word += command.slice(i, end + 1);
            quoted = true;
            inWord = true;
            i = end + 1;
        }
        else if (c === "\\" && i + 1 < command.length) {
            word += command.slice(i, i + 2);
            inWord = true;
            i += 2;
        }
        else if (/\s/.test(c)) {
            flush();
            i++;
        }
        else {
            const op = OPS.find((o) => command.startsWith(o, i));
            if (op !== undefined) {
                flush();
                out.push({ op });
                i += op.length;
            }
            else {
                word += c;
                inWord = true;
                i++;
            }
        }
    }
    flush();
    return out;
}
function segments(tokens) {
    const out = [];
    let words = [];
    let op = null;
    for (const t of tokens) {
        if ("op" in t) {
            out.push({ words, op });
            words = [];
            op = t.op;
        }
        else
            words.push(t);
    }
    out.push({ words, op });
    return out;
}
// `head`/`tail` with nothing but a count: the count (default 10), else null.
function count(words, name) {
    const [first, ...args] = words.map((w) => w.text);
    if (first !== name)
        return null;
    const [a = "", b = ""] = args;
    let n;
    if (args.length === 0)
        n = "10";
    else if (args.length === 1)
        n = /^-(?:n)?(\d+)$/.exec(a)?.[1];
    else if (args.length === 2 && a === "-n" && /^\d+$/.test(b))
        n = b;
    return n === undefined ? null : Number(n);
}
const dimSpan = (text) => ({ text, dim: true });
function segmentSpans(words) {
    const out = [];
    let program = false;
    words.forEach((w, i) => {
        if (i > 0)
            out.push({ text: " " });
        if (w.text === "2>&1")
            out.push({ text: "+err", tone: "warning" });
        else if (!program && /^[A-Za-z_]\w*=/.test(w.text))
            out.push(dimSpan(w.text));
        else if (!program) {
            program = true;
            out.push({ text: w.text, tone: "claude", bold: true });
        }
        else if (w.quoted)
            out.push({ text: w.text, tone: "success" });
        else if (w.text.startsWith("-"))
            out.push({ text: w.text, tone: "subtle" });
        else
            out.push({ text: w.text });
    });
    return out;
}
// null for a multi-line command or one with an open quote.
export function annotate(command) {
    if (command.includes("\n"))
        return null;
    const tokens = tokenize(command);
    if (tokens === null)
        return null;
    const segs = segments(tokens);
    const line = [];
    segs.forEach((seg, i) => {
        const piped = seg.op === "|" || seg.op === "|&";
        if (seg.op === "|&")
            line.push({ text: " +err", tone: "warning" });
        if (piped && i === segs.length - 1) {
            const head = count(seg.words, "head");
            if (head !== null) {
                line.push(dimSpan(` ↑ first ${String(head)}`));
                return;
            }
            const tail = count(seg.words, "tail");
            if (tail !== null) {
                line.push(dimSpan(` ↓ last ${String(tail)}`));
                return;
            }
        }
        if (piped)
            line.push(dimSpan(" → "));
        else if (seg.op !== null)
            line.push(dimSpan(` ${seg.op} `));
        line.push(...segmentSpans(seg.words));
    });
    return line;
}
// The exit code and elapsed time of a failed call, as one error-tone span (an empty Line when nothing is known).
export function exitMeta(call) {
    if (call.status !== "error")
        return [];
    const parts = [];
    const out = call.output;
    const code = typeof out === "string"
        ? /^(?:Error: )?Exit code (\d+)/.exec(out.split("\n", 1)[0] ?? "")?.[1]
        : field(out, "exitCode");
    if (typeof code === "number" || typeof code === "string")
        parts.push(`exit ${String(code)}`);
    if (call.elapsedMs !== null)
        parts.push(duration(call.elapsedMs));
    return parts.length ? [{ text: parts.join(" · "), tone: "error" }] : [];
}
