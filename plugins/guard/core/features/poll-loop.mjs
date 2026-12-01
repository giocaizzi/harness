// Hand-made forge waits, read from the command as written (pure: no I/O). A quoted string is one inert word, so
// `"done"`, `> done.txt` or an echoed script never look like shell keywords; the code inside `$( … )` and backticks
// of a double-quoted string stays live, so `until [ "$(gh pr view 5 …)" = MERGED ]` is still a read in its loop.
// The payload of `sh -c`, `eval` and `-Command` is read again.
import { defined } from "../command/util.mjs";
const NEUTRAL = /[\s;&|(){}]/g;
function tokenize(src) {
    const out = [];
    let word = "";
    let has = false;
    let quoted;
    const flush = () => {
        if (has)
            out.push({ t: word, sep: false, q: quoted });
        word = "";
        has = false;
        quoted = undefined;
    };
    const sep = (c) => {
        flush();
        out.push({ t: c, sep: true });
    };
    const add = (s) => {
        word += s;
        has = true;
    };
    const text = (raw) => {
        add(`Q${raw.replace(NEUTRAL, "_")}`);
        quoted = raw;
    };
    // A double-quoted string from `i` (past its quote): literal text is one inert word, $( ) and backticks are code.
    const dquote = (from) => {
        let i = from;
        let lit = "";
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
        emit();
        return i;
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
                    add("_");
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
                flush();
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
            else if (";|{}()\n".includes(c)) {
                if (c === "(")
                    depth++;
                if (c === ")")
                    depth--;
                sep(c);
                i++;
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
// Command position: the start, after a separator, or after `do`, `then`, `else`, `elif`, `!`, `time`.
const OPENERS = new Set(["do", "then", "else", "elif", "!", "time"]);
function positions(toks) {
    let pos = true;
    return toks.map((tk) => {
        const at = !tk.sep && pos;
        pos = tk.sep || (at && OPENERS.has(tk.t));
        return at;
    });
}
const GH = /(?:^|\/)gh$/;
const words = (toks, from) => {
    const out = [];
    for (let i = from; i < toks.length && !toks[i]?.sep; i++)
        out.push(defined(toks[i]));
    return out;
};
// A forge read: `gh pr view|checks|status`, `gh run view|list`, `gh api` on pulls, actions/runs, check-runs,
// commits/<x>/status, or graphql unless the call holds a mutation (a write, quoted or not).
const readAt = (toks, i) => {
    if (!GH.test(toks[i]?.t ?? ""))
        return false;
    const [a, b, ...rest] = words(toks, i + 1).map((w) => w.t);
    if (a === "pr")
        return b === "view" || b === "checks" || b === "status";
    if (a === "run")
        return b === "view" || b === "list";
    if (a !== "api")
        return false;
    const args = [b ?? "", ...rest].join(" ");
    return (/\b(?:pulls|actions\/runs|check-runs)\b|commits\/[^\s/]+\/status\b/.test(args) ||
        (/\bgraphql\b/.test(args) && !/mutation/i.test(args)));
};
const holdsRead = (toks, from, to) => toks.slice(from, to + 1).some((_, k) => readAt(toks, from + k));
const SLEEPS = new Set(["sleep", "start-sleep"]);
const holdsSleep = (toks, cmd, from, to) => toks.some((tk, i) => i >= from && i <= to && cmd[i] && SLEEPS.has(tk.t.toLowerCase()));
const holds = (toks, cmd, from, to) => holdsSleep(toks, cmd, from, to) && holdsRead(toks, from, to);
// Bash: `while|until|for|select` ... `done`, nested loops tracked; an outermost loop holds both a sleep and a read.
const BASH_LOOPS = new Set(["while", "until", "for", "select"]);
const bashLoop = (toks, cmd) => {
    const stack = [];
    for (let i = 0; i < toks.length; i++) {
        if (!cmd[i])
            continue;
        const t = toks[i]?.t ?? "";
        // `while (` with one paren is PowerShell's.
        const ps = toks[i + 1]?.t === "(" && toks[i + 2]?.t !== "(";
        if (BASH_LOOPS.has(t) && !ps)
            stack.push(i);
        else if (t === "done" && stack.length) {
            const start = defined(stack.pop());
            if (!stack.length && holds(toks, cmd, start, i))
                return true;
        }
    }
    return false;
};
// PowerShell: `foreach|while|for (…) { … }` and `do { … } until|while (…)`, by paren and brace depth.
const closing = (toks, open) => {
    const o = toks[open]?.t ?? "";
    const c = o === "(" ? ")" : "}";
    let depth = 0;
    for (let i = open; i < toks.length; i++) {
        const t = toks[i]?.t;
        if (t === o)
            depth++;
        else if (t === c && --depth === 0)
            return i;
    }
    return toks.length - 1;
};
const skipNewlines = (toks, from) => {
    let i = from;
    while (toks[i]?.t === "\n")
        i++;
    return i;
};
const psLoop = (toks, cmd) => toks.some((tk, i) => {
    if (!cmd[i])
        return false;
    const w = tk.t.toLowerCase();
    if (["foreach", "while", "for"].includes(w) && toks[i + 1]?.t === "(") {
        const block = skipNewlines(toks, closing(toks, i + 1) + 1);
        return (toks[block]?.t === "{" && holds(toks, cmd, i, closing(toks, block)));
    }
    if (w !== "do")
        return false;
    const block = skipNewlines(toks, i + 1);
    if (toks[block]?.t !== "{")
        return false;
    const tail = skipNewlines(toks, closing(toks, block) + 1);
    const l = toks[tail]?.t.toLowerCase();
    return ((l === "until" || l === "while") &&
        toks[tail + 1]?.t === "(" &&
        holds(toks, cmd, i, closing(toks, tail + 1)));
});
// `watch [options] <command>`: the command's words, quoted or not, are a forge read.
const WATCH_VALUE = new Set(["-n", "--interval"]);
const watchTest = (toks, cmd) => toks.some((tk, i) => {
    if (!cmd[i] || tk.t !== "watch")
        return false;
    let j = i + 1;
    while (toks[j] && !toks[j]?.sep && toks[j]?.t.startsWith("-")) {
        j += WATCH_VALUE.has(toks[j]?.t ?? "") ? 2 : 1;
    }
    const tail = words(toks, j)
        .map((w) => w.q ?? w.t)
        .join(" ");
    const inner = tokenize(tail);
    return holdsRead(inner, 0, inner.length - 1);
});
const readTest = (toks) => holdsRead(toks, 0, toks.length - 1);
// The payload of `sh -c`, `eval` and `-Command` is a command of its own.
const runsPayload = (tk) => !!tk &&
    !tk.sep &&
    (/^-[a-z]*c$/.test(tk.t) || /^-command$/i.test(tk.t) || tk.t === "eval");
function scan(command, test, depth = 0) {
    const toks = tokenize(command);
    if (test(toks, positions(toks)))
        return true;
    return (depth < 3 &&
        toks.some((tk, i) => tk.q !== undefined &&
            runsPayload(toks[i - 1]) &&
            scan(tk.q, test, depth + 1)));
}
// A loop that sleeps and reads the forge, both inside it (its condition or body, up to its `done` or closing brace).
export const pollLoop = (command) => scan(command, (toks, cmd) => bashLoop(toks, cmd) || psLoop(toks, cmd));
// `watch` re-running a forge read, the read quoted or not.
export const watchRead = (command) => scan(command, watchTest);
// A forge read anywhere in the command.
export const forgeRead = (command) => scan(command, readTest);
