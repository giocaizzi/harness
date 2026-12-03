const NEUTRAL = /[\s;&|(){}]/g;
export function scan(src) {
    const out = [];
    // Heredoc body ranges (data, not code), each up to the newline after its delimiter line.
    const bodies = [];
    let word = "";
    let plain = "";
    let has = false;
    let quoted;
    const flush = () => {
        if (has)
            out.push({ t: word, w: plain, sep: false, q: quoted });
        word = "";
        plain = "";
        has = false;
        quoted = undefined;
    };
    const sep = (c, sub) => {
        flush();
        out.push({ t: c, w: c, sep: true, sub });
    };
    const add = (t, w = t) => {
        word += t;
        plain += w;
        has = true;
    };
    const text = (raw) => {
        add(`Q${raw.replace(NEUTRAL, "_")}`, raw);
        quoted = raw;
    };
    // Past the `))` that closes an arithmetic expression whose `((` ends at `from`, or -1 when it does not close or
    // holds a substitution (then it is read as code: a misread must never hide a later line).
    const arith = (from) => {
        let d = 2;
        for (let i = from; i < src.length; i++) {
            const c = src[i];
            if (c === "(")
                d++;
            else if (c === ")") {
                if (--d === 0)
                    return src[i - 1] === ")" ? i + 1 : -1;
            }
            else if (c === "`" ||
                (c === "$" && src[i + 1] === "(" && src[i + 2] !== "("))
                return -1;
        }
        return -1;
    };
    // A double-quoted string from `i` (past its quote): literal text is one inert word, $( ) and backticks are code.
    const dquote = (from) => {
        let i = from;
        let lit = "";
        let nextQuote = -2;
        const emit = () => {
            text(lit);
            lit = "";
        };
        while (i < src.length) {
            const c = src[i] ?? "";
            if (c === "\\") {
                lit += src[i + 1] ?? "";
                i += 2;
            }
            else if (c === '"') {
                emit();
                quoted = src.slice(from, i);
                return i + 1;
            }
            else if (c === "$" &&
                src[i + 1] === "(" &&
                arith(i + 3) >= 0 &&
                src[i + 2] === "(") {
                const e = arith(i + 3);
                lit += src.slice(i, e);
                i = e;
            }
            else if (c === "$" && src[i + 1] === "(") {
                emit();
                sep(";", 1);
                i = code(i + 2, ")");
                sep(";", 2);
            }
            else if (c === "`") {
                // A backtick is a substitution only when it closes before the string does (PowerShell's escape, as in
                // "`$true", has no partner).
                if (nextQuote < i)
                    nextQuote = src.indexOf('"', i + 1);
                const close = src.indexOf("`", i + 1);
                if (close >= 0 && (nextQuote < 0 || close < nextQuote)) {
                    emit();
                    sep(";", 1);
                    i = code(i + 1, "`");
                    sep(";", 2);
                }
                else {
                    lit += c;
                    i++;
                }
            }
            else {
                lit += c;
                i++;
            }
        }
        emit();
        return i;
    };
    // Heredoc delimiters read on the current line: their bodies (data, not code) start after its newline.
    const pending = [];
    // From `from` (just past a newline): skip each pending body, through its delimiter line.
    const skipBodies = (from) => {
        let i = from;
        for (const { word, dash } of pending.splice(0)) {
            const start = i;
            while (i < src.length) {
                let e = src.indexOf("\n", i);
                if (e < 0)
                    e = src.length;
                const line = src.slice(i, e);
                const done = (dash ? line.replace(/^\t+/, "") : line) === word;
                // Stop on the newline after the delimiter line, which the caller reads.
                i = done ? e : Math.min(e + 1, src.length);
                if (done)
                    break;
            }
            bodies.push([start, i]);
        }
        return i;
    };
    // `<<[-]WORD` at `i`: record the delimiter and return the index after it, or -1: a here-string (`<<<`), `<<=`
    // and a `<<` with no delimiter word are not heredocs. The word may be partly quoted (`E"O"F`).
    const heredoc = (i) => {
        if (src[i + 2] === "<" || src[i + 2] === "=")
            return -1;
        const dash = src[i + 2] === "-";
        let k = i + (dash ? 3 : 2);
        while (src[k] === " " || src[k] === "\t")
            k++;
        const start = k;
        let w = "";
        while (k < src.length &&
            k - start < 200 &&
            !/[\s;&|(){}<>]/.test(src[k] ?? "")) {
            const c = src[k] ?? "";
            if (c === "'" || c === '"') {
                const e = src.indexOf(c, k + 1);
                if (e < 0 || src.slice(k, e).includes("\n"))
                    return -1;
                w += src.slice(k + 1, e);
                k = e + 1;
            }
            else if (c === "\\") {
                w += src[k + 1] ?? "";
                k += 2;
            }
            else {
                w += c;
                k++;
            }
        }
        if (k === start)
            return -1;
        pending.push({ word: w, dash });
        return k;
    };
    // Code from `from`; with `stop` set, up to and past its closing `)` or backtick.
    const code = (from, stop) => {
        let i = from;
        let depth = 0;
        while (i < src.length) {
            const c = src[i] ?? "";
            if (c === "\\") {
                if (src[i + 1] === "\n")
                    flush();
                else
                    add("_", src[i + 1] ?? "");
                i += 2;
            }
            else if (c === "'") {
                const e = src.indexOf("'", i + 1);
                const end = e < 0 ? src.length : e;
                text(src.slice(i + 1, end));
                i = end + 1;
            }
            else if (c === '"') {
                i = dquote(i + 1);
            }
            else if (c === "`") {
                sep(";");
                i++;
                if (stop === "`")
                    return i;
            }
            else if (c === "$" && src[i + 1] === "{") {
                const e = src.indexOf("}", i);
                add("_");
                i = e < 0 ? src.length : e + 1;
            }
            else if (c === "$" &&
                src[i + 1] === "(" &&
                src[i + 2] === "(" &&
                arith(i + 3) >= 0) {
                add("_");
                i = arith(i + 3);
            }
            else if (c === "(" && src[i + 1] === "(" && !has && arith(i + 2) >= 0) {
                add("_");
                i = arith(i + 2);
            }
            else if (c === "#" && !has) {
                // A comment runs to the end of the line.
                while (i < src.length && src[i] !== "\n")
                    i++;
            }
            else if (c === "$" && src[i + 1] === "(") {
                i++;
            }
            else if (c === ")" && stop === ")" && depth === 0) {
                flush();
                return i + 1;
            }
            else if (c === "&") {
                // `&>log`, `>&2` and `2>&1` redirect; only a lone `&` or `&&` ends a command.
                if (src[i - 1] === ">" || src[i - 1] === "<" || src[i + 1] === ">")
                    add(c);
                else
                    sep(c);
                i++;
            }
            else if (c === "<" && src[i + 1] === "<" && src[i + 2] === "<") {
                add("<<<");
                i += 3;
            }
            else if (c === "<" && src[i + 1] === "<") {
                const after = heredoc(i);
                if (after < 0) {
                    add(c);
                    i++;
                }
                else {
                    flush();
                    i = after;
                }
            }
            else if (";|{}()\n".includes(c)) {
                if (c === "(")
                    depth++;
                if (c === ")")
                    depth--;
                sep(c);
                i++;
                if (c === "\n" && pending.length)
                    i = skipBodies(i);
            }
            else if (/\s/.test(c)) {
                flush();
                i++;
            }
            else {
                add(c);
                i++;
            }
        }
        flush();
        return i;
    };
    code(0, "");
    return { toks: out, bodies };
}
export const tokenize = (src) => scan(src).toks;
// The command without its heredoc bodies and delimiter lines (what is left runs, or is a quoted word).
export function withoutBodies(src) {
    let out = "";
    let at = 0;
    for (const [a, b] of scan(src).bodies) {
        out += src.slice(at, a);
        at = b;
    }
    return out + src.slice(at);
}
// Command position: the start, after a separator, or after a keyword that takes a command.
const OPENERS = new Set([
    "do",
    "then",
    "else",
    "elif",
    "if",
    "while",
    "until",
    "!",
    "time",
]);
export function positions(toks) {
    const out = [];
    let pos = true;
    for (const tk of toks) {
        const at = !tk.sep && pos;
        pos = tk.sep || (at && OPENERS.has(tk.t));
        out.push(at);
    }
    return out;
}
