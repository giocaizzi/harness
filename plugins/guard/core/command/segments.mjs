import { analysis, gitDirs, gitPlain } from "./analysis.mjs";
import { parseShell } from "../shell/parse.mjs";
import { forEachChild } from "../vendor/unbash/parser.mjs";
import { PLAIN_PATH } from "../features/deletes.mjs";
import { isTempPath } from "./temp-paths.mjs";
// `for VAR in w1 w2; do BODY; done` with only plain words in the list becomes BODY once per word, $VAR and ${VAR}
// replaced, so each removal target can be judged. Loops are found on the shell AST (top-level statements and the
// compound lists under them, never substitutions or `-c` strings), so a `for` or `done` inside a string or heredoc
// never counts. Not expanded, so `$VAR` stays and asks: a list with globs, quotes or expansions, a body that names
// VAR otherwise (assigns, reads, unsets it) or holds another loop, an unclosed loop, or a command that does not parse.
const PLAIN_LIST = /^[\w./@%+=:,-]+$/;
const LOOPS = new Set(["For", "Select", "While", "ArithmeticFor"]);
const walk = (node, visit) => {
    if (node.type === "Word" || !visit(node))
        return;
    forEachChild(node, (child) => {
        walk(child, visit);
    });
};
const hasLoop = (node) => {
    let found = false;
    walk(node, (n) => {
        if (LOOPS.has(n.type))
            found = true;
        return !found;
    });
    return found;
};
export function expandLoops(command) {
    const parsed = parseShell(command);
    if (parsed === null)
        return command;
    const edits = [];
    try {
        for (const { offset, script } of parsed.fragments) {
            walk(script, (n) => {
                if (n.type !== "For")
                    return true;
                const { wordlist, body } = n;
                const first = body.commands[0];
                const last = body.commands.at(-1);
                const text = script.source ?? command.slice(offset);
                // The body is its statements; what follows the last one up to `done` must be only blanks and `;`, so a
                // trailing comment never swallows the text after the loop. A heredoc anywhere in the loop is not expanded:
                // its body may sit past the statement or past `done`.
                const tail = last === undefined
                    ? undefined
                    : /^([^]*?)(?<=[\s;&])done\s*$/.exec(text.slice(last.end, n.end))?.[1];
                const bodyText = first === undefined || last === undefined || tail === undefined
                    ? undefined
                    : text.slice(first.pos, last.end);
                if (tail === undefined ||
                    !/^[\s;]*$/.test(tail) ||
                    /<<(?!<)/.test(text.slice(n.pos, n.end)) ||
                    wordlist === undefined ||
                    wordlist.length === 0 ||
                    bodyText === undefined ||
                    n.end <= n.pos ||
                    wordlist.some((w) => !PLAIN_LIST.test(w.text) ||
                        (w.parts ?? []).some((p) => p.type !== "Literal")) ||
                    hasLoop(body))
                    return false;
                const name = n.name.text;
                const ref = new RegExp(`(?<!\\\\)\\$(?:${name}(?!\\w)|\\{${name}\\})`, "g");
                if (new RegExp(`\\b${name}\\b`).test(bodyText.replace(ref, "")))
                    return false;
                edits.push({
                    start: n.pos + offset,
                    end: n.end + offset,
                    text: wordlist
                        .map((w) => bodyText.replace(ref, () => w.text))
                        .join("\n"),
                });
                return false;
            });
        }
    }
    catch {
        return command;
    }
    return splice(command, edits);
}
// The simple commands of a command (after loop expansion, redirections dropped, git's global options removed), each
// with the directory it runs in. A relative path after `cd DIR` is in DIR, and after `git -C DIR` in DIR too. `cd` is
// followed only through plain `;`/`&&` chains with a plain DIR, up to the first subshell, group, `||` or conditional:
// a `cd` at or after one, or a `pushd`, makes the directory UNKNOWN_DIR, which no check accepts, and so does the first
// of them once a `cd` was followed (the `cd` may not have run). What runs before it keeps its directory, so a
// `(make test)` at the end of a cleanup chain no longer hides where an earlier delete ran.
// Paths are resolved the way the shell would, by position (owner decision D5): a leading `~` or `$HOME` from the
// environment, `$PWD` from the directory a followed `cd` reached (an absolute one only), and `$NAME` from an
// assignment earlier in the same command (`NAME=/abs/path`, `NAME=$(mktemp -d)`, `export NAME=…`), the latest one
// winning. A prefix assignment (`NAME=v cmd`) holds for that command only, so it is never followed. An unset or
// external variable, `~user` or a value that is not a plain path stays as written and asks.
// A double-quoted word with no spaces or other expansions ("$TMPDIR/x", "$S") is that word: unquote it so the
// temp check can resolve it instead of seeing the blanked string. The quotes are found on the AST, so an escaped quote
// (`"a\"b"`) or one inside a substitution never pairs with another.
// Only path-safe characters: a `'`, `#`, `<`, `;`, `|`, `&`, paren or glob unquoted would change how the rest reads.
const SIMPLE_QUOTED = /^"((?:\$\{?\w+\}?)?[\w./@%+=:,-]*)"$/;
export function unquoteSimple(command) {
    const parsed = parseShell(command);
    if (parsed === null)
        return command;
    const edits = [];
    const visit = (n, offset) => {
        if (n.type === "DoubleQuoted") {
            const m = SIMPLE_QUOTED.exec(n.text);
            if (m) {
                edits.push({
                    start: offset + n.pos,
                    end: offset + n.end,
                    text: m[1] ?? "",
                });
                return;
            }
        }
        forEachChild(n, (child) => {
            visit(child, offset);
        });
    };
    try {
        for (const { offset, script } of parsed.fragments)
            visit(script, offset);
    }
    catch {
        return command;
    }
    return splice(command, edits);
}
// `command` with each edit's span replaced, in order, an edit overlapping an earlier one dropped.
function splice(command, edits) {
    edits.sort((x, y) => x.start - y.start);
    let out = "";
    let at = 0;
    for (const e of edits) {
        if (e.start < at)
            continue;
        out += command.slice(at, e.start) + e.text;
        at = e.end;
    }
    return out + command.slice(at);
}
export const UNKNOWN_DIR = "<cd?>";
export const REMOTE_DIR = "<remote>";
export const NO_TARGET = "<none>";
const CD = /(?:^|[\s({])(?:cd|chdir|set-location|sl|pushd|popd|push-location|pop-location)(?=\s|$)/i;
const PLAIN_CD = /^\s*(?:cd|chdir|set-location|sl)(?:\s+(\S+))?\s*$/i;
const PLAIN_DIR = /^[\w.@%+=:,\\/~][\w.@%+=:,\\/~-]*$/;
// Where `cd` stops being followed: a separator that opens a subshell or a branch, or a group or keyword that starts one.
const BRANCH_SEP = new Set(["(", ")", "||", ";;"]);
const BRANCH_CODE = /^\s*[{}]|(?:^|[\s;&|])(?:if|then|else|elif|fi|case|esac|for|while|until|select|do|done)(?=[\s;]|$)/i;
// A `cd` piped or sent to the background runs in a subshell and changes nothing after it.
const SUBSHELL_SEP = new Set(["|", "|&", "&"]);
const ABSOLUTE = /^(?:[\\/]|[a-z]:|~|\$|%)/i;
export const inDir = (dir, p) => !dir || ABSOLUTE.test(p) ? p : `${dir}/${p}`;
const MKTEMP = /^\$\(mktemp(\s+-[dqu]+)*(\s+(-t|--tmpdir(=\S+)?)(\s+[\w.-]+)?)?\)$/;
const DECLARE = /^(?:export|declare|typeset|local|readonly)$/;
// Words before an assignment that still make it one: `export A=1`, `env A=1 cmd`.
export const DECLARE_WORDS = /^(?:export|declare|typeset|local|readonly|env)$/;
const VAR_REF = /^\$(?:\{(\w+)\}|(\w+))(?=[\\/]|$)/;
// `word` with a leading `~`, `$HOME`, `$PWD` or `$NAME` resolved from `vars` (assignments so far), `env` and `pwd`
// (the absolute directory a followed `cd` reached); else as written.
export function expandPath(word, vars, env, pwd) {
    if (/^~(?=[\\/]|$)/.test(word))
        return env.HOME ? env.HOME.replace(/[\\/]+$/, "") + word.slice(1) : word;
    const m = VAR_REF.exec(word);
    if (!m)
        return word;
    const name = m[1] ?? m[2];
    if (name === undefined)
        return word;
    const value = name in vars
        ? vars[name]
        : name === "HOME"
            ? env.HOME?.replace(/[\\/]+$/, "")
            : name === "PWD"
                ? pwd
                : undefined;
    return value ? value + word.slice(m[0].length) : word;
}
// A command made only of assignments (`A=1 B=2`, `export A=1`): they persist, so later commands see them.
function assign(cmd, vars, env, pwd) {
    const words = cmd.words.filter((w, i) => !(i === 0 && DECLARE.test(w.val)));
    if (!words.length || !words.every((w) => /^[A-Za-z_]\w*=/.test(w.val)))
        return false;
    for (const w of words) {
        const name = w.val.slice(0, w.val.indexOf("="));
        const raw = w.raw
            .slice(w.raw.indexOf("=") + 1)
            .replace(/^"([\s\S]*)"$/, "$1");
        const value = expandPath(w.val.slice(name.length + 1), vars, env, pwd);
        if (MKTEMP.test(raw))
            vars[name] = "/tmp/mktemp.placeholder";
        else if (/^(?:[\\/]|[a-z]:[\\/])/i.test(value) && PLAIN_PATH.test(value))
            vars[name] = value;
        else if (isTempPath(value, env))
            vars[name] = value;
        else
            vars[name] = null;
    }
    return true;
}
// One level of commands (the top level, or a payload), each with its directory; payloads follow their command, in
// the directory it runs in (a remote payload starts in no known directory, without this machine's HOME). A command
// that hands its words to another host or a container (`ssh host rm -rf x`) is judged only through its payload.
// Each entry: { seg (redirections dropped), code, words, redirs (output redirection targets), dir, remote, resolve(path) }.
// A `cd` holds past the end of its chain (`;`, a newline, `&`) only when it surely ran: nothing but assignments and
// other sure `cd`s ran before it in the whole command (`ran`, inherited by payloads), so nothing could have removed or
// moved its directory first, and that directory exists (`env.dirs`, which the adapter gathers through `cdDirs`). Else
// a failed `cd x; rm -rf y` (or `rm -rf x; cd x; rm -rf y`) would delete `./y`, so the directory becomes UNKNOWN_DIR
// after the break. Within a chain
// (`cd x && rm -rf y`) a failed `cd` stops what follows, so it always holds there.
// A payload whose text the outer shell expands first (`bash -c "…$X…"`, an ssh command, a heredoc: `p.expanded`)
// resolves `$NAME` and `$PWD` with the outer values (`frozen`), not with its own assignments and `cd`s; one that also
// escapes a `\$` for its own shell (`bash -c "D=x; rm -rf \$D"`) resolves neither, so its variables ask.
// `cds`, when given, collects every directory a `cd` reaches, each taken to exist (see cdDirs).
const CHAIN_BREAK = new Set([";", "\n", "&"]);
export const ABS_DIR = /^(?:\/|[a-z]:[\\/])/i;
// A redirection and its target (`2>&1`, `> out`, `>>log`, `<in`), dropped from a segment. Its file descriptor digits
// are taken only from the start of a run of digits (`(?<!\d)\d+`): with a bare `\d*`, a long run of digits not followed
// by `<` or `>` is rescanned from each of its digits, quadratic, past the hook budget at 100k digits. A match never
// ends inside a run of digits, and a start inside one matches only when the start of its run does, so the matches
// are the same (core/command/segments.test.mjs checks them against the old scan).
export const REDIRECT = /(?:(?<!\d)\d+)?[<>]+(&\d+|\s*[^\s;&|]+)/g;
// A descriptor duplication (`2>&1`, `<&3`), linear the same way.
export const FD_DUP = /(?:(?<!\d)\d+)?[<>]&\d+/g;
function levelSegments(a, baseDir, remote, env, outer = {}, frozen = null, cds = null, ranBefore = false) {
    const vars = { ...outer };
    let ran = ranBefore;
    let dir = baseDir;
    let followCd = true;
    let sure = true;
    let chainSure = !ranBefore;
    const out = [];
    for (const [i, cmd] of a.commands.entries()) {
        const seg = cmd.code.replace(REDIRECT, " ");
        if (i > 0 && CHAIN_BREAK.has(cmd.sep)) {
            if (dir !== baseDir && (!sure || cmd.sep === "&"))
                dir = UNKNOWN_DIR;
            chainSure = !ran;
        }
        // The first subshell, group, `||` or conditional: a later `cd` is not followed, nor an earlier one past it.
        if (followCd && (BRANCH_SEP.has(cmd.sep) || BRANCH_CODE.test(cmd.code))) {
            followCd = false;
            if (dir !== baseDir)
                dir = UNKNOWN_DIR;
        }
        const pwd = frozen
            ? frozen.pwd
            : ABS_DIR.test(dir) && PLAIN_PATH.test(dir)
                ? dir
                : undefined;
        const snapshot = frozen ? frozen.vars : { ...vars };
        const resolve = (p) => expandPath(p, snapshot, env, pwd);
        const ranHere = ran;
        if (assign(cmd, vars, env, pwd)) {
            // nothing runs
        }
        else if (CD.test(seg)) {
            const m = followCd &&
                !SUBSHELL_SEP.has(cmd.sep) &&
                !SUBSHELL_SEP.has(a.commands[i + 1]?.sep ?? "") &&
                PLAIN_CD.exec(seg);
            const to = m && (m[1] === undefined ? env.HOME : resolve(m[1]));
            dir =
                to && PLAIN_DIR.test(to) && !to.startsWith("~")
                    ? inDir(dir, to)
                    : UNKNOWN_DIR;
            if (cds && dir !== UNKNOWN_DIR)
                cds.push(dir);
            sure = chainSure =
                chainSure &&
                    dir !== UNKNOWN_DIR &&
                    (cds !== null || env.dirs?.has(dir) === true);
            // bash resets $PWD and $OLDPWD on every cd.
            delete vars.PWD;
            delete vars.OLDPWD;
        }
        else {
            chainSure = false;
            ran = true;
            if (!cmd.payloads.some((p) => p.remote && p.kind !== "subst"))
                out.push({
                    seg: gitPlain(seg),
                    code: cmd.code,
                    words: cmd.words,
                    redirs: cmd.redirs,
                    dir: gitDirs(seg).map(resolve).reduce(inDir, dir),
                    remote,
                    resolve,
                });
        }
        for (const p of cmd.payloads) {
            const inner = p.expanded === "escaped"
                ? { vars: {}, pwd: undefined }
                : p.expanded
                    ? { vars: snapshot, pwd }
                    : frozen;
            out.push(...(p.remote
                ? levelSegments(p.analysis, REMOTE_DIR, true, {}, {}, inner)
                : levelSegments(p.analysis, dir, remote, env, snapshot, inner, cds, ranHere)));
        }
    }
    return out;
}
const prepared = (command) => analysis(unquoteSimple(expandLoops(command)));
export function segments(command, env = {}) {
    return levelSegments(prepared(command), "", false, env);
}
// Every directory a `cd` in the command reaches on this machine, as the engine names it (relative to the cwd when it
// does not start with `/`): the adapter checks which exist and passes them back as `env.dirs`.
export function cdDirs(command, env = {}) {
    const cds = [];
    levelSegments(prepared(command), "", false, env, {}, null, cds);
    return [...new Set(cds)];
}
