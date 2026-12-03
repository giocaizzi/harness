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
