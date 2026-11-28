import { defined } from "../command/util.mjs";
import { analyze, units } from "../shell.mjs";
// One plain `gh` command, read without a shell tokenizer: its words, or null for anything else. Single-quoted spans are
// literal in POSIX shells, and so is a double-quoted one without `\`, `$` or a backtick, or `{name}`; each stays one word. Any
// shell syntax left after that (a separator, redirection, substitution, glob, escape, comment, leftover quote, newline)
// gives null, so a misread line is never taken for a plain command.
export function plainGh(command) {
    if (command.includes("\0"))
        return null;
    const spans = [];
    const rest = command
        .replace(/'([^']*)'|"([^"\\$`]*)"/g, (_, s, d) => `\0${String(spans.push(s ?? d ?? "") - 1)}\0`)
        .replace(/\{[A-Za-z_]\w*\}/g, (b) => `\0${String(spans.push(b) - 1)}\0`);
    if (/[;&|<>(){}$`\\#\n\r'"*?[\]]/.test(rest))
        return null;
    const words = rest
        .trim()
        .split(/[ \t]+/)
        .map((w) => w.replace(/\0(\d+)\0/g, (_, i) => defined(spans[Number(i)])));
    return words[0] === "gh" ? words.slice(1) : null;
}
const API_LONG = {
    "--hostname": true,
    "--cache": true,
    "--header": true,
    "--input": true,
    "--jq": true,
    "--method": true,
    "--preview": true,
    "--raw-field": true,
    "--field": true,
    "--template": true,
    "--include": false,
    "--paginate": false,
    "--silent": false,
    "--slurp": false,
    "--verbose": false,
};
const API_SHORT = {
    X: "--method",
    H: "--header",
    f: "--raw-field",
    F: "--field",
    q: "--jq",
    t: "--template",
    p: "--preview",
};
// What a plain `gh` command does: 'read' (`issue|pr view|list|status` without `--web`; `gh api` with GET and no field,
// `--input` or unknown flag), { write: <endpoint> } for another `gh api` call, else null.
export function ghAction(args) {
    const positional = [];
    for (let i = 0; i < args.length && positional.length < 2; i++) {
        const a = args[i];
        if (a === undefined)
            break;
        if (["-R", "--repo", "--hostname"].includes(a))
            i++;
        else if (!a.startsWith("-"))
            positional.push(a);
    }
    const pos0 = positional[0];
    const pos1 = positional[1];
    if (pos0 !== undefined &&
        ["issue", "pr"].includes(pos0) &&
        pos1 !== undefined &&
        ["view", "list", "status"].includes(pos1)) {
        return args.some((a) => /^--web(?:=|$)|^-[A-Za-z]*w/.test(a))
            ? null
            : "read";
    }
    if (pos0 !== "api")
        return null;
    let method = "GET";
    let endpoint = null;
    let body = false;
    for (let i = args.indexOf("api") + 1; i < args.length; i++) {
        const a = args[i];
        if (a === undefined)
            break;
        if (a.startsWith("--")) {
            const eq = a.indexOf("=");
            const [flag, glued] = eq !== -1 ? [a.slice(0, eq), a.slice(eq + 1)] : [a, null];
            if (!(flag in API_LONG))
                return null;
            if (API_LONG[flag]) {
                const val = glued ?? args[++i] ?? "";
                if (flag === "--method")
                    method = val.toUpperCase();
                if (flag === "--raw-field" || flag === "--field" || flag === "--input")
                    body = true;
            }
        }
        else if (a.startsWith("-") && a.length > 1) {
            const m = /^-i*([A-Za-z])=?(.*)$/.exec(a);
            const m1 = m?.[1];
            if (!m || m1 === undefined || !(m1 in API_SHORT)) {
                if (!/^-i+$/.test(a))
                    return null;
                continue;
            }
            const shortFlag = API_SHORT[m1];
            const m2 = m[2];
            const shortVal = (m2 !== undefined && m2 !== "") || a.includes("=")
                ? (m2 ?? "")
                : (args[++i] ?? "");
            if (shortFlag === "--method")
                method = shortVal.toUpperCase();
            if (shortFlag === "--raw-field" ||
                shortFlag === "--field" ||
                shortFlag === "--input")
                body = true;
        }
        else if (endpoint === null)
            endpoint = a;
        else
            return null;
    }
    return method === "GET" && !body ? "read" : { write: endpoint ?? "" };
}
// Subcommands that cannot send a body the guard cannot read to a labels or issues endpoint (`gh api` can).
const GH_SUBCOMMANDS = new Set([
    "issue",
    "pr",
    "repo",
    "run",
    "workflow",
    "search",
    "release",
    "project",
    "auth",
    "label",
    "browse",
    "status",
]);
// How many times a line runs `gh` with `api` or a subcommand the guard cannot read literally (`gh $'a'pi`, `gh "$X"`,
// `gh>/dev/null api`, zsh `=gh`, `gh` as a parameter's value or default: `${X:=gh}`, `${X:-gh}`). Read with quotes and
// backslashes removed, as the shell joins them; `-R`/`--repo` may come first.
function opaqueGhCount(flat) {
    let count = 0;
    for (const m of flat.matchAll(/(?:^|[\s;&|(){}`!=])(?:[^\s;&|(){}`!=]*\/)?gh(?:\.exe)?(?=[\s;&|(){}`<>]|$)/g)) {
        // A bounded window after each match keeps a line of many `gh`s linear; a word cut off there reads as opaque.
        const start = m.index + m[0].length;
        const words = flat
            .slice(start, start + 512)
            .split(/[\s;&|()<>`]+/)
            .filter(Boolean);
        if (start + 512 < flat.length)
            words.pop();
        let i = 0;
        while (words[i] === "-R" ||
            words[i] === "--repo" ||
            (words[i] ?? "").startsWith("--repo=")) {
            i += (words[i] ?? "").includes("=") ? 1 : 2;
        }
        const sub = words[i];
        if (sub === undefined || !GH_SUBCOMMANDS.has(sub))
            count++;
    }
    return (count + (flat.match(/\$\{[^{}]*(?<![\w.])gh(?:\.exe)?\}/gi)?.length ?? 0));
}
export const opaqueGh = (flat) => opaqueGhCount(flat) > 0;
// Whether every `gh` call opaqueGh counts in a line is a plain `gh` command (plainGh) of its own at the top level, in a
// line the shell reader splits cleanly: `echo …; gh api user; git remote -v` is three commands, not an opaque `gh` (G26).
// The calls must add up to the line's: one in a heredoc body (which may be run as a script later) or in a substitution
// or payload is not a plain command. A line that defines `gh` (a function or an alias) never passes.
export function plainGhCalls(command) {
    const flat = command.replace(/['"\\]/g, "");
    if (/(?:^|[\s;&|(){}`])(?:function\s+gh(?:\.exe)?\b|gh(?:\.exe)?\s*\(\s*\)|alias\s+(?:-\S+\s+)*gh=)/.test(flat))
        return false;
    const a = analyze(command);
    if (a.opaque)
        return false;
    let found = 0;
    for (const { cmd, depth } of units(a)) {
        const n = opaqueGhCount(cmd.raw.replace(/['"\\]/g, ""));
        if (!n)
            continue;
        // A read only: a plain `gh <word>` may be an alias or extension that writes.
        const args = plainGh(cmd.raw);
        if (n !== 1 ||
            depth !== 0 ||
            cmd.payloads.length ||
            args === null ||
            ghAction(args) !== "read")
            return false;
        found++;
    }
    return found === opaqueGhCount(flat);
}
// Whether one plain `gh` command sends a body the guard cannot read to a labels or issues endpoint.
export function unreadableBody(args) {
    const action = ghAction(args);
    if (!action || action === "read")
        return action !== "read";
    const path = defined(action.write.split("?")[0]).replace(/\/+$/, "");
    return !(/\/comments(?:\/\d+)?$/.test(path) ||
        (path && !/(?:^|\/)(?:labels|issues)(?:\/|$)/.test(path)));
}
