import { ghAction, opaqueGh, plainGh, plainGhCalls, unreadableBody, } from "./gh-reader.mjs";
import { defined } from "../command/util.mjs";
import { units, analyze, commandWords } from "../shell.mjs";
// Fail closed while a registered run is active. A command that names the label, approval or takeover (in any quoting or case, as
// GitHub compares), is denied unless it is one plain `gh` read; adding and removing alike are the owner's. A `gh` command with a
// body the guard cannot read (`--input`, a `key=@file` field) is denied unless it is one plain `gh api` call writing to
// a `/comments` endpoint or a path outside `/labels` and `/issues`; so is any other line running `gh api` (opaqueGh) unless
// each such call in it is a plain command (plainGhCalls). A label the shell builds (`$L`) stays out of sight
// (docs/guard.md).
export function touchesApprovalLabel(command, label) {
    const want = label.trim().toLowerCase();
    if (!want)
        return false;
    // A backslash-newline is a line continuation: the shell joins the word (`agent-o\⏎k`).
    command = command.replace(/\\\r?\n/g, "");
    const named = new RegExp(`(?<![\\w-])${want.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w-])`, "i");
    const flat = command.replace(/['"\\]/g, "");
    const args = plainGh(command);
    const action = args && ghAction(args);
    // A glued short flag is read without its flag (`-lagent-ok`).
    if (named.test(command) ||
        flat
            .split(/\s+/)
            .some((w) => named.test(w) || named.test(w.replace(/^-[A-Za-z]=?/, ""))))
        return action !== "read";
    // A Windows path to gh (`C:\…\gh.exe`) loses its backslashes in `flat`: deny it outright.
    if (!args && /\\gh(?:\.exe)?(?![\w-])/i.test(command))
        return true;
    // A line of several commands passes when each `gh api` call in it is plain; the label and body checks cover the line.
    if (!args && opaqueGh(flat) && !plainGhCalls(command))
        return true;
    // A body in a line of several commands is not matched to its call: denied, as before.
    if (/\bgh\b/.test(flat) && /--input\b|=@/.test(flat))
        return args ? unreadableBody(args) : true;
    return false;
}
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
// Whether a word holds an expansion outside double quotes, which the shell splits into more words: a value can then
// carry a flag (`-b $F` with F='y --label x').
function unquotedExpansion(raw) {
    for (let i = 0, q = null; i < raw.length; i++) {
        const c = raw[i];
        if (q === "'")
            q = c === "'" ? null : q;
        else if (c === "\\")
            i++;
        else if (q === '"')
            q = c === '"' ? null : q;
        else if (c === "`" || (c === "$" && /[\w{(@*#?!$-]/.test(raw[i + 1] ?? "")))
            return true;
        else if (c === "$" && raw[i + 1] === "'")
            i = !raw.includes("'", i + 2) ? raw.length : raw.indexOf("'", i + 2);
        else if (c === "'" || c === '"')
            q = c;
    }
    return false;
}
// Words that open a compound command or negate one: the reader keeps them in front of the command they hold
// (`{ gh …`, `then gh …`, `! gh …`, `coproc gh …`, `function f { gh …`). `time` (with its `-p` and `--`) is one of
// them only before another reserved word (`time { gh …; }`, `time ! gh …`); before a command it is a wrapper, which
// the wrapper table reads (`time -p gh …`).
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
export function dropReserved(words) {
    let i = 0;
    while (i < words.length) {
        if (defined(words[i]).val === "time" &&
            !dynamicText(defined(words[i]).raw)) {
            let t = i + 1;
            while (t < words.length &&
                (defined(words[t]).val === "-p" || defined(words[t]).val === "--"))
                t++;
            if (!words[t] ||
                dynamicText(defined(words[t]).raw) ||
                !(RESERVED.has(defined(words[t]).val) ||
                    defined(words[t]).val === "function"))
                break;
            i = t;
        }
        // A named coprocess (`coproc NAME { … }`): the name is not the command.
        else if (defined(words[i]).val === "coproc" &&
            /^[{(]$/.test(words[i + 2]?.val ?? ""))
            i += 2;
        else if (RESERVED.has(defined(words[i]).val) &&
            !dynamicText(defined(words[i]).raw))
            i++;
        else if (defined(words[i]).val === "function")
            i += 2;
        else
            break;
    }
    return words.slice(i);
}
// `gh issue|pr create|edit` flags that take no value: a word after one of them is not its value.
const GH_BOOLEAN = new Set([
    "-d",
    "--draft",
    "--dry-run",
    "-f",
    "--fill",
    "--fill-first",
    "--fill-verbose",
    "--no-maintainer-edit",
    "-w",
    "--web",
    "-e",
    "--editor",
]);
// A `gh issue|pr create|edit` whose flags the text cannot show (#246): a non-literal subcommand, a
// flag name that expands (`--add-${A}el`), a whole word that expands where no value-taking flag precedes it (`"$F"`),
// an unquoted expansion anywhere (the shell splits it into words, flags included), or arguments added by xargs. Quoted
// values pass (`-b "$(cat body.md)"`, `--body-file "$TMPDIR/b.md"`); so does a gh
// command that cannot add labels (`gh pr view $N`). Also any word naming a label flag once the reader decoded it
// (`-$'l'`). Read with the shell reader, so `$'…'` and line continuations are already resolved.
export function ghBuildsLabelFlag(command) {
    for (const u of units(analyze(command))) {
        const words = commandWords(dropReserved(u.cmd.words));
        if ((words[0]?.val.split(/[\\/]/).pop() ?? "").replace(/\.exe$/i, "") !== "gh")
            continue;
        let i = 1;
        while (words[i] &&
            defined(words[i]).val.startsWith("-") &&
            !dynamicText(defined(words[i]).raw))
            i += ["-R", "--repo", "--hostname"].includes(defined(words[i]).val)
                ? 2
                : 1;
        const [group, verb] = [words[i], words[i + 1]];
        if (!group)
            continue;
        if (dynamicText(group.raw) ||
            (["issue", "pr"].includes(group.val) && (!verb || dynamicText(verb.raw))))
            return true;
        if (!["issue", "pr"].includes(group.val) ||
            !["create", "edit"].includes(defined(verb).val))
            continue;
        if (u.cmd.words.some((w) => w.val === "xargs"))
            return true;
        for (let k = i + 2; k < words.length; k++) {
            const { val, raw } = defined(words[k]);
            if (/label/i.test(val.split("=")[0] ?? "") || val.startsWith("-l"))
                return true;
            if (!dynamicText(raw))
                continue;
            if (unquotedExpansion(raw))
                return true;
            if (val.startsWith("--")) {
                if (dynamicText(raw.split("=")[0] ?? ""))
                    return true;
            }
            else if (val.startsWith("-") && val.length > 1) {
                // The flag letter as the shell joins it: `-"$X"` is `-$X`.
                if (/[$`*?[{]/.test(raw.replace(/["']/g, "")[1] ?? ""))
                    return true;
            }
            else {
                const prev = defined(words[k - 1]).val;
                if (!(prev.startsWith("-") &&
                    !prev.includes("=") &&
                    !GH_BOOLEAN.has(prev) &&
                    k - 1 > i + 1))
                    return true;
            }
        }
    }
    return false;
}
// A command that may change a label: it mentions one (`--add-label`, `/labels`, `gh label`) or a gh, hub or glab line
// passes `-l`, read with line continuations joined and quotes and backslashes removed as the shell joins them
// (`--add-lab''el`), and is not one plain `gh` read.
export function changesLabels(command) {
    command = command.replace(/\\\r?\n/g, "");
    const flat = command.replace(/['"\\]/g, "");
    if (!/label/i.test(flat) &&
        !(/\b(?:gh|hub|glab)\b/.test(flat) && /(?:^|\s)-l/.test(flat)))
        return false;
    const args = plainGh(command);
    return !args || ghAction(args) !== "read";
}
