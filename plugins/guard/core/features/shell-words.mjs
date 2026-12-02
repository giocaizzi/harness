const NEUTRAL = /[\s;&|(){}]/g;
export function tokenize(src) {
    const out = [];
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
    const sep = (c) => {
        flush();
        out.push({ t: c, w: c, sep: true });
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
            else if (c === "$" && src[i + 1] === "(") {
                emit();
                sep(";");
                i = code(i + 2, ")");
                sep(";");
            }
            else if (c === "`") {
                // A backtick is a substitution only when it closes before the string does (PowerShell's escape, as in
                // "`$true", has no partner).
                if (nextQuote < i)
                    nextQuote = src.indexOf('"', i + 1);
                const close = src.indexOf("`", i + 1);
                if (close >= 0 && (nextQuote < 0 || close < nextQuote)) {
                    emit();
                    sep(";");
                    i = code(i + 1, "`");
                    sep(";");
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
        }
        return i;
    };
    // `<<[-]WORD` at `i`: record the delimiter and return the index after it, or -1 (a here-string has none).
    const heredoc = (i) => {
        if (src[i + 2] === "<")
            return -1;
        const dash = src[i + 2] === "-";
        const from = i + (dash ? 3 : 2);
        const m = /^[ \t]*(?:'([^'\n]*)'|"([^"\n]*)"|\\?([^\s;&|(){}<>'"]+))/.exec(src.slice(from, from + 200));
        if (!m)
            return -1;
        pending.push({ word: m[1] ?? m[2] ?? m[3] ?? "", dash });
        return from + m[0].length;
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
    return out;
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
