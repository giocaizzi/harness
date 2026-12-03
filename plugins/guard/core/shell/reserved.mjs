import { defined } from "../command/util.mjs";
// Whether a word's text changes at run time: a parameter or command substitution, or an unquoted glob or brace
// list. `$'…'` is not: the reader already decoded it into the word's value.
export function dynamicText(raw) {
    for (let i = 0, q = null; i < raw.length; i++) {
        const c = raw[i];
        if (q === "'")
            q = c === "'" ? null : q;
        else if (c === "\\")
            i++;
        else if (c === "`" || (c === "$" && /[\w{(@*#?!$-]/.test(raw[i + 1] ?? "")))
            return true;
        else if (q === '"')
            q = c === '"' ? null : q;
        else if (c === "$" && raw[i + 1] === "'")
            i = !raw.includes("'", i + 2) ? raw.length : raw.indexOf("'", i + 2);
        else if (c === "'" || c === '"')
            q = c;
        else if (/[*?[]/.test(defined(c)) ||
            (c === "{" && /^\{[^}]*(?:,|\.\.)[^}]*\}/.test(raw.slice(i))))
            return true;
    }
    return false;
}
// Words that open a compound command or negate one: the reader keeps them in front of the command they hold
// (`{ gh …`, `then gh …`, `! gh …`, `coproc gh …`, `function f { gh …`, `while bash -c …`). `time` (with its `-p` and
// `--`) is one of them only before another reserved word (`time { gh …; }`, `time ! gh …`); before a command it is a
// wrapper, which the wrapper table reads (`time -p gh …`). `case … in`, `for … in` and `select … in` run nothing
// themselves: the reader splits each pattern (`a)`) and each `do` into commands of their own.
const RESERVED = new Set([
    "{",
    "(",
    "!",
    "do",
    "then",
    "else",
    "elif",
    "if",
    "while",
    "until",
    "coproc",
]);
const reserved = (w) => w !== undefined && RESERVED.has(w.val) && !dynamicText(w.raw);
/** The index of the first word past the reserved words at command position: the command they hold starts there.
 * One pass over the words, so a long run of them stays linear. */
export function reservedEnd(words) {
    let i = 0;
    while (i < words.length) {
        const w = defined(words[i]);
        if (w.val === "time" && !dynamicText(w.raw)) {
            let t = i + 1;
            while (t < words.length &&
                (defined(words[t]).val === "-p" || defined(words[t]).val === "--"))
                t++;
            const next = words[t];
            if (!next ||
                dynamicText(next.raw) ||
                !(RESERVED.has(next.val) || next.val === "function"))
                break;
            i = t;
        }
        // A named coprocess (`coproc NAME { … }`): the name is not the command.
        else if (w.val === "coproc" && /^[{(]$/.test(words[i + 2]?.val ?? ""))
            i += 2;
        else if (reserved(w))
            i++;
        else if (w.val === "function")
            i += 2;
        else
            break;
    }
    return Math.min(i, words.length);
}
