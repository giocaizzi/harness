import { defined } from "../command/util.mjs";
import { dropReserved, dynamicText } from "./label-guard.mjs";
import { plainGh } from "./gh-reader.mjs";
import { units, analyze, wrapped } from "../shell.mjs";
// Whether one glob alternative matches `target` (lowercase), ignoring case as macOS and Windows do. Linear: the pattern is
// read once into tokens, runs of `*` collapse, and a table over the short target replaces regex backtracking (a word of
// a hundred stars hung the hook). A POSIX class (`[[:alpha:]]`) is not parsed: it counts as a match.
export function globMatches(pattern, target) {
    const tokens = [];
    for (let i = 0; i < pattern.length; i++) {
        const c = pattern[i];
        if (c === "*") {
            if (tokens.at(-1) !== "*")
                tokens.push("*");
        }
        else if (c === "?")
            tokens.push(() => true);
        else if (c === "[" && pattern.indexOf("]", i + 2) > 0) {
            const end = pattern.indexOf("]", i + 2);
            let body = pattern.slice(i + 1, end);
            if (body.includes("[:") || body.includes("[=") || body.includes("[."))
                return true;
            const negate = /^[!^]/.test(body);
            if (negate)
                body = body.slice(1);
            const has = (ch) => {
                for (let k = 0; k < body.length; k++) {
                    if (body[k + 1] === "-" && k + 2 < body.length) {
                        if (ch >= defined(body[k]) && ch <= defined(body[k + 2]))
                            return true;
                        k += 2;
                    }
                    else if (body[k] === ch)
                        return true;
                }
                return false;
            };
            // Either case may name the file: a class matches when it takes either one, a negated class when it lacks either.
            tokens.push((ch) => negate
                ? !(has(ch) && has(ch.toUpperCase()))
                : has(ch) || has(ch.toUpperCase()));
            i = end;
        }
        else {
            const lower = defined(c).toLowerCase();
            tokens.push((ch) => ch === lower);
        }
    }
    let dp = Array.from({ length: target.length + 1 }, (_, j) => j === 0);
    for (const t of tokens) {
        const next = Array.from({ length: target.length + 1 }, () => false);
        if (t === "*") {
            let matched = false;
            for (let j = 0; j <= target.length; j++)
                next[j] = matched = matched || (dp[j] ?? false);
        }
        else
            for (let j = 0; j < target.length; j++)
                next[j + 1] = Boolean(dp[j]) && t(defined(target[j]));
        dp = next;
    }
    return dp[target.length] ?? false;
}
// Whether a glob or brace word (basename) could name `gh` or `gh.exe`. One level of `{a,b}` is expanded, at most 64
// alternatives; `{a..b}`, a second brace group or a word over 256 characters counts as a match.
function globMatchesGh(word) {
    const name = word.split("/").pop();
    if (defined(name).length > 256)
        return true;
    const brace = /\{([^{}]*)\}/.exec(defined(name));
    let alts = [name];
    if (brace) {
        const parts = defined(brace[1]).split(",");
        if (defined(brace[1]).includes("..") ||
            /[{}]/.test(defined(name).slice(brace.index + brace[0].length)) ||
            parts.length > 64)
            return true;
        alts = parts.map((p) => defined(name).slice(0, brace.index) +
            p +
            defined(name).slice(brace.index + brace[0].length));
    }
    return alts.some((alt) => globMatches(defined(alt), "gh") || globMatches(defined(alt), "gh.exe"));
}
// Whether one word may name `gh` without spelling it: a name that decodes to `gh` (or `gh.exe`, trailing dots allowed,
// which Windows drops) only with case folded, an ANSI-C string read or a trailing dot, or a glob or brace list that
// could match it.
function hidesGh(w) {
    const spelled = w.raw.replace(/['"\\]/g, "");
    if (/^gh(?:\.exe)?\.*$/i.test(defined(w.val.split("/").pop())) &&
        !/(?:^|\/)gh(?:\.exe)?$/.test(spelled))
        return true;
    return !/[$`]/.test(w.raw) && dynamicText(w.raw) && globMatchesGh(w.val);
}
// A command, at any depth, that the shell may resolve to `gh` though its text does not spell `gh` (hidesGh). The text
// checks above never see such a call. The words at command position are read, past reserved words (`then`, `{`, `!`,
// `coproc`): each known wrapper and the command it runs, its options read with that wrapper's own table
// (`sudo -E -u x …`, `timeout -s KILL 5 nice …`; a string a wrapper runs, env -S or watch, is a unit of its own). A unit
// with a wrapper option the table does not know is read whole. A name the shell builds from a variable (`$GH`) stays
// out of sight, and so does a command behind a wrapper the reader does not know (`busybox`, `chronic`).
export function ghHidden(command) {
    const plain = (w) => w !== undefined && !w.val.startsWith("-") && !/^[A-Za-z_]\w*=/.test(w.val);
    for (const { cmd } of units(analyze(command))) {
        const words = dropReserved(cmd.words);
        const run = wrapped(words);
        const read = run.unsure ? words : run.heads.map((i) => defined(words[i]));
        if (read.some((w) => plain(w) && hidesGh(defined(w))))
            return true;
    }
    return false;
}
// A plain `gh` command whose real command the guard cannot see: an alias or extension (`gh <name>` that is not one of gh's
// own commands), or one that makes, swaps or runs one (`gh alias set|import`, `gh extension install|upgrade|remove|exec`). Other lines are left to
// touchesApprovalLabel, which denies a non-plain `gh` with an unknown subcommand already.
export function ghUnseen(command, rules) {
    const args = plainGh(command.replace(/\\\r?\n/g, ""));
    if (!args)
        return false;
    const positional = [];
    for (let i = 0; i < args.length && positional.length < 2; i++) {
        if (["-R", "--repo", "--hostname"].includes(defined(args[i])))
            i++;
        else if (!defined(args[i]).startsWith("-"))
            positional.push(args[i]);
    }
    const [cmd, sub] = positional;
    if (cmd === undefined)
        return false;
    if (!rules.run.ghCommands.includes(cmd))
        return true;
    return ((cmd === "alias" && ["set", "import"].includes(defined(sub))) ||
        (["extension", "extensions", "ext"].includes(cmd) &&
            ["install", "upgrade", "remove", "exec"].includes(defined(sub))));
}
