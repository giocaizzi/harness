export const DECODERS = /^(?:base64|gbase64|openssl|xxd|uudecode)$/;
export const ASSIGNMENT = /^[A-Za-z_]\w*=/;
export const basename = (w) => w.replace(/^.*[\\/]/, "").toLowerCase();
const ESCAPE_CHARS = {
    n: "\n",
    t: "\t",
    r: "\r",
    a: "\x07",
    b: "\b",
    e: "\x1b",
    f: "\f",
    v: "\v",
};
// ANSI-C quoting ($'…'): the common escapes.
export function ansiC(s) {
    return s.replace(/\\(x[0-9a-fA-F]{1,2}|[0-7]{1,3}|.)/g, (_m, e) => {
        if (e.startsWith("x"))
            return String.fromCharCode(parseInt(e.slice(1), 16));
        if (/^[0-7]/.test(e))
            return String.fromCharCode(parseInt(e, 8));
        return ESCAPE_CHARS[e] ?? e;
    });
}
// The index just past the `)` closing a `$(` or `(` that opens at `i` (src[i] is the first char inside), quotes and
// nesting respected. src.length when unbalanced.
function closeParen(src, i) {
    let depth = 1;
    let heredocs = [];
    while (i < src.length) {
        const c = src[i];
        const doc = c === "<" ? /^<<(-?)\s*(['"]?)(\w+)\2/.exec(src.slice(i)) : null;
        if (doc?.[3] && src[i + 2] !== "<") {
            heredocs.push({ delim: doc[3], strip: doc[1] === "-" });
            i += doc[0].length;
        }
        else if (c === "\n" && heredocs.length) {
            i++;
            for (const h of heredocs) {
                while (i < src.length) {
                    const nl = src.indexOf("\n", i);
                    const line = src.slice(i, nl < 0 ? src.length : nl);
                    i = nl < 0 ? src.length : nl + 1;
                    if ((h.strip ? line.replace(/^\t+/, "") : line) === h.delim)
                        break;
                }
            }
            heredocs = [];
        }
        else if (c === "\\")
            i += 2;
        else if (c === "'")
            i = src.indexOf("'", i + 1) + 1 || src.length + 1;
        else if (c === '"')
            i = closeDouble(src, i + 1);
        else if (c === "`")
            i = src.indexOf("`", i + 1) + 1 || src.length + 1;
        else if (c === "(") {
            depth++;
            i++;
        }
        else if (c === ")") {
            if (--depth === 0)
                return i + 1;
            i++;
        }
        else
            i++;
    }
    return src.length;
}
// The index just past the `"` closing a double-quoted string whose content starts at `i`.
function closeDouble(src, i) {
    while (i < src.length && src[i] !== '"') {
        if (src[i] === "\\")
            i += 2;
        else if (src.startsWith("$(", i) && !src.startsWith("$((", i))
            i = closeParen(src, i + 2);
        else if (src[i] === "`")
            i = src.indexOf("`", i + 1) + 1 || src.length;
        else
            i++;
    }
    return i + 1;
}
const OPS = ["&&", "||", "|&", ";;", ";", "|", "&", "\n", "(", ")"];
/** Scan `src` into simple commands with quoted strings blanked, heredocs captured, and comments removed. */
export function scan(src) {
    const commands = [];
    const current = { command: null };
    let sep = "";
    const pending = [];
    const start = (i) => {
        current.command ??= {
            start: i,
            end: i,
            raw: "",
            code: "",
            words: [],
            heredocs: [],
            redirs: [],
            payloads: [],
            sep,
        };
        return current.command;
    };
    const finish = () => {
        if (current.command &&
            (current.command.words.length || current.command.code.trim()))
            commands.push(current.command);
        current.command = null;
    };
    let i = 0;
    const n = src.length;
    while (i < n) {
        const c = src[i] ?? "";
        if (c === " " || c === "\t" || c === "\r") {
            if (current.command)
                current.command.code += c;
            i++;
            continue;
        }
        if (c === "\\" && src[i + 1] === "\n") {
            i += 2;
            continue;
        }
        if (c === "#" && (i === 0 || /[ \t\r\n;&|()]/.test(src[i - 1] ?? ""))) {
            while (i < n && src[i] !== "\n")
                i++;
            continue;
        }
        const op = !src.startsWith("&>", i)
            ? OPS.find((o) => src.startsWith(o, i))
            : undefined;
        // A `(` right after `=`, `@`, `?`, `*`, `+` or `!` belongs to the word before it: a bash array (`x=(a b)`), an
        // extglob (`@(a|b)`) or zsh's `=(cmd)`, whose body is a command. Read past the group: stopping at it looped forever.
        if (op === "(" &&
            current.command &&
            /[=@?*+!]$/.test(current.command.code)) {
            const end = closeParen(src, i + 1);
            const text = src.slice(i, end);
            const w = current.command.words.at(-1);
            if (w) {
                if (w.val === "=")
                    w.substs.push({
                        text: src.slice(i + 1, end - (src[end - 1] === ")" ? 1 : 0)),
                        quoted: false,
                    });
                w.val += text;
                w.raw += text;
            }
            current.command.code += text;
            i = end;
            continue;
        }
        if (op) {
            if (current.command)
                current.command.end = i;
            // A newline right after `&&`, `||`, a pipe or `&` continues the line: the operator stays the separator.
            const continued = op === "\n" &&
                !current.command &&
                ["&&", "||", "|", "|&", "&"].includes(sep);
            finish();
            if (!continued)
                sep = op;
            i += op.length;
            if (op === "\n" && pending.length)
                i = readHeredocs(src, i, pending);
            continue;
        }
        const active = start(i);
        // A redirection: `<<`/`<<-` opens a heredoc; `<<<`, `>`, `>>`, `<`, `>&`, `&>`, `2>` take one word.
        const redir = /^[<>]\(/.test(src.slice(i, i + 2))
            ? null
            : /^(\d*)(<<<|<<-|<<|&>>|&>|>>|>&|<&|>\||>|<)/.exec(src.slice(i));
        if (redir?.[2]) {
            const opText = redir[2];
            i += redir[0].length;
            while (src[i] === " " || src[i] === "\t")
                i++;
            const target = readWord(src, i);
            i = target.end;
            if (opText === "<<" || opText === "<<-") {
                pending.push({
                    delim: target.word.val,
                    strip: opText === "<<-",
                    cmd: active,
                });
                active.code += ` ${redir[0]}${target.word.val} `;
            }
            else {
                active.code += ` ${redir[0]}${target.code} `;
                // An output redirection's file (`>&2`, `>&-` duplicate a descriptor): what the command writes besides its arguments.
                if (opText.includes(">") &&
                    !(opText === ">&" && /^(?:\d+|-)$/.test(target.word.val)))
                    active.redirs.push(target.word);
            }
            continue;
        }
        const { word, code, end } = readWord(src, i);
        active.words.push(word);
        active.code += code;
        i = end;
    }
    if (current.command)
        current.command.end = n;
    finish();
    for (const cmd of commands)
        cmd.raw = src.slice(cmd.start, cmd.end).trim();
    return commands;
}
// Heredoc bodies after the newline at `i`, in order; returns the index after the last delimiter line.
function readHeredocs(src, i, pending) {
    for (const h of pending.splice(0)) {
        const lines = [];
        while (i < src.length) {
            const nl = src.indexOf("\n", i);
            const line = src.slice(i, nl < 0 ? src.length : nl);
            i = nl < 0 ? src.length : nl + 1;
            if ((h.strip ? line.replace(/^\t+/, "") : line) === h.delim)
                break;
            lines.push(h.strip ? line.replace(/^\t+/, "") : line);
        }
        h.cmd.heredocs.push(lines.join("\n"));
    }
    return i;
}
// One word from `i`: its value (quotes removed, escapes applied), its code (quoted parts as ""), the command
// substitutions in it, and where it ends.
function readWord(src, i) {
    const word = { val: "", raw: "", substs: [], quoted: false };
    let code = "";
    const begin = i;
    while (i < src.length) {
        const c = src[i] ?? "";
        // Only a blank (space, tab; CR for CRLF lines), a newline or an operator ends a word, as in the shell: a vertical
        // tab, form feed or Unicode space is part of the word. Ending a word on one the scan loop does not skip looped forever.
        if (/[ \t\r\n;&|()<>]/.test(c)) {
            // `<(…)`/`>(…)` process substitution and `=(` (zsh) are part of the word.
            if ((c === "<" || c === ">") && src[i + 1] === "(") {
                const end = closeParen(src, i + 2);
                word.substs.push({
                    text: src.slice(i + 2, end - 1),
                    quoted: false,
                });
                word.val += src.slice(i, end);
                code += src.slice(i, end);
                i = end;
                continue;
            }
            break;
        }
        if (c === "\\") {
            if (src[i + 1] === "\n") {
                i += 2;
                continue;
            }
            word.val += src[i + 1] ?? "";
            code += src.slice(i, i + 2);
            i += 2;
        }
        else if (c === "'") {
            const end = src.indexOf("'", i + 1);
            const stop = end < 0 ? src.length : end;
            word.val += src.slice(i + 1, stop);
            word.quoted = true;
            code += '""';
            i = stop + 1;
        }
        else if (c === "$" && src[i + 1] === "'") {
            let j = i + 2;
            while (j < src.length && src[j] !== "'")
                j += src[j] === "\\" ? 2 : 1;
            word.val += ansiC(src.slice(i + 2, j));
            word.quoted = true;
            code += '""';
            i = j + 1;
        }
        else if (c === '"') {
            const end = closeDouble(src, i + 1);
            const inner = src.slice(i + 1, end - 1);
            word.val += inner.replace(/\\([$`"\\\n])/g, "$1");
            word.quoted = true;
            for (const s of substitutions(inner))
                word.substs.push({ text: s, quoted: true });
            code += '""';
            i = end;
        }
        else if (c === "$" && src[i + 1] === "(" && src[i + 2] !== "(") {
            const end = closeParen(src, i + 2);
            const inner = src.slice(i + 2, end - 1);
            word.substs.push({ text: inner, quoted: false });
            word.val += src.slice(i, end);
            code += `$(${codeOf(inner)})`;
            i = end;
        }
        else if (c === "`") {
            const end = src.indexOf("`", i + 1);
            const stop = end < 0 ? src.length : end;
            word.substs.push({
                text: src.slice(i + 1, stop),
                quoted: false,
            });
            word.val += src.slice(i, stop + 1);
            code += `\`${codeOf(src.slice(i + 1, stop))}\``;
            i = stop + 1;
        }
        else if (c === "$" && src[i + 1] === "(") {
            const end = closeParen(src, i + 2);
            word.val += src.slice(i, end);
            code += src.slice(i, end);
            i = end;
        }
        else if (c === "$" && src[i + 1] === "{") {
            const end = src.indexOf("}", i);
            const stop = end < 0 ? src.length : end + 1;
            word.val += src.slice(i, stop);
            code += src.slice(i, stop);
            i = stop;
        }
        else {
            word.val += c;
            code += c;
            i++;
        }
    }
    word.raw = src.slice(begin, i);
    return { word, code, end: i };
}
// The $(…) and `…` substitutions inside a double-quoted string's content.
function substitutions(inner) {
    const out = [];
    let i = 0;
    while (i < inner.length) {
        if (inner[i] === "\\")
            i += 2;
        else if (inner.startsWith("$(", i) && !inner.startsWith("$((", i)) {
            const end = closeParen(inner, i + 2);
            out.push(inner.slice(i + 2, end - 1));
            i = end;
        }
        else if (inner[i] === "`") {
            const end = inner.indexOf("`", i + 1);
            const stop = end < 0 ? inner.length : end;
            out.push(inner.slice(i + 1, stop));
            i = stop + 1;
        }
        else
            i++;
    }
    return out;
}
/** Return the executable code of a shell fragment (quoted text as `""`, heredocs and comments dropped). */
export const codeOf = (src) => scan(src)
    .map((c) => `${c.sep && c.sep !== "\n" ? `${c.sep} ` : ""}${c.code.trim()}`)
    .join(" ")
    .trim();
