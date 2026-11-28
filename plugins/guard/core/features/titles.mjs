import { defined } from "../command/util.mjs";
import { analysis } from "../command/analysis.mjs";
import { scan, commandWords, units } from "../shell.mjs";
// Commands that set a commit or PR/MR title: [command words, title flags, flags that read the message from a file].
// az's -t is --target-branch, so az has --title only.
const TITLED = [
    [
        ["git", "commit"],
        /^(?:-[a-zA-Z]*m|--message)$/,
        /^(?:-[a-zA-Z]*F|--file)$/,
    ],
    [["gh", "pr", /^(?:create|edit)$/], /^(?:--title|-t)$/],
    [["glab", "mr", /^(?:create|update)$/], /^(?:--title|-t)$/],
    [["az", "repos", "pr", /^(?:create|update)$/], /^--title$/],
];
// git's global options before the subcommand (`git -C dir`, `-c k=v`, `--no-pager`): the ones that take a value.
export const GIT_VALUE = new Set([
    "-C",
    "-c",
    "--git-dir",
    "--work-tree",
    "--namespace",
    "--config-env",
    "--attr-source",
]);
// The message a word passes, or null when it cannot be read statically: a variable, a substitution other than
// `"$(cat <<'EOF' … EOF)"`, or a backtick. Single-quoted text is literal.
function literal(word) {
    const sub = /^"\$\(([\s\S]*)\)"$/.exec(word.raw);
    if (sub && word.substs.length === 1) {
        const [cat, ...rest] = scan(sub[1] ?? "");
        return cat &&
            !rest.length &&
            commandWords(cat.words)[0]?.val === "cat" &&
            cat.heredocs.length === 1
            ? (cat.heredocs[0] ?? null)
            : null;
    }
    return /[$`]/.test(word.raw.replace(/'[^']*'/g, "")) ? null : word.val;
}
function stripGitGlobalOptions(words) {
    if (words[0]?.val !== "git")
        return [...words];
    let k = 1;
    while (words[k]?.val.startsWith("-")) {
        k += GIT_VALUE.has(defined(words[k]).val) ? 2 : 1;
    }
    return [words[0], ...words.slice(k)];
}
function extractTitleFlag(words, index, flagRe, fileRe) {
    const current = defined(words[index]);
    const v = current.val;
    const eq = /^(--[\w-]+)=([\s\S]*)$/.exec(v);
    if (eq) {
        return {
            flag: defined(eq[1]),
            value: {
                ...current,
                val: defined(eq[2]),
                raw: current.raw.slice(current.raw.indexOf("=") + 1),
            },
        };
    }
    const joined = !v.startsWith("--") && /^(-[a-zA-Z]*?[mF])(.+)$/.exec(v);
    if (joined && !flagRe.test(v) && !fileRe?.test(v)) {
        return {
            flag: defined(joined[1]),
            value: {
                ...current,
                val: defined(joined[2]),
                raw: current.raw.slice(defined(joined[1]).length),
            },
        };
    }
    return {
        flag: v,
        value: words[index + 1],
    };
}
// The title one simple command sets, or null: the first title flag's value (`-m "x"`, `-mx`, `--title=x`), or the
// first line of a heredoc passed as `-F -` / `--file=-`. Only a command at command position counts, so
// `echo git commit -m x` sets none; a message read from a file or stdin without a heredoc is not read.
function titleIn(cmd) {
    const words = stripGitGlobalOptions(commandWords(cmd.words));
    const vals = words.map((w) => w.val);
    const titled = TITLED.find(([name]) => name.every((n, i) => typeof n === "string" ? vals[i] === n : n.test(vals[i] ?? "")));
    if (!titled)
        return null;
    const [name, flag, file] = titled;
    for (let i = name.length; i < words.length; i++) {
        if (vals[i] === "--")
            break;
        const { flag: f, value } = extractTitleFlag(words, i, flag, file);
        if (f !== undefined && file?.test(f)) {
            return value?.val === "-" && cmd.heredocs.length
                ? (cmd.heredocs[0] ?? null)
                : null;
        }
        if (f !== undefined && flag.test(f)) {
            return value ? literal(value) : null;
        }
    }
    return null;
}
// Every title a command sets, in order: each simple command at command position, payloads (bash -c, ssh) included.
export function titlesOf(command) {
    return units(analysis(command))
        .map((u) => titleIn(u.cmd))
        .filter((t) => t !== null)
        .map((t) => defined(t).split("\n")[0] ?? "");
}
// The first title that does not match the org's PR-title check (giocaizzi/.github `pr-title.yml`), or null. Git's own
// merge commit subjects ("Merge branch …") are skipped.
export function badTitle(command, rules) {
    const re = new RegExp(`^(${rules.titles.types.join("|")})(\\([a-z0-9._/-]+\\))?!?: [a-z].*$`);
    return (titlesOf(command).find((t) => !re.test(t) &&
        !/^Merge (?:branch|pull request|remote-tracking branch|tag|commit) /.test(t)) ?? null);
}
