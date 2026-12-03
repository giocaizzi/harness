// Hand-made forge waits, read from the command as written (pure: no I/O), in one linear pass over its tokens
// (`shell-words.mts`). Only a command word counts: `echo gh pr view 5` and `echo sleep 30` run neither. The word may
// be quoted (`"gh"`, `g"h"`, `\gh`), a path (`/usr/bin/sleep`) or wrapped (`command`, `builtin`, `exec`, `nohup`,
// `nice`, `env`, `timeout`, `gtimeout`). The payload of `sh -c`, `eval` and `pwsh -Command` is read again.
// Fail open: a command over CAP characters, or one the scan cannot parse, is no wait.
import { defined } from "../command/util.mjs";
import { positions, tokenize } from "./shell-words.mjs";
export const CAP = 64 * 1024;
const WRAPPERS = new Set([
    "command",
    "builtin",
    "exec",
    "nohup",
    "nice",
    "env",
    "timeout",
    "gtimeout",
]);
const base = (w) => w.slice(w.lastIndexOf("/") + 1).toLowerCase();
const word = (toks, i) => {
    const tk = toks[i];
    return tk && !tk.sep ? tk : undefined;
};
// The index after a wrapper's own options (and `timeout`'s duration), or -1 when it only looks something up.
function skipWrapper(toks, from, wrapper) {
    // Options that take the next word as their value.
    const valued = new Set(wrapper === "env"
        ? ["-u", "-C", "-S"]
        : wrapper === "nice"
            ? ["-n"]
            : wrapper.endsWith("timeout")
                ? ["-k", "-s"]
                : []);
    let j = from;
    for (let tk = word(toks, j); tk; tk = word(toks, j)) {
        if (wrapper === "command" && /^-[vV]$/.test(tk.w))
            return -1;
        if (tk.w.startsWith("-") && tk.w !== "-")
            j += valued.has(tk.w) ? 2 : 1;
        else if (wrapper === "env" && tk.w.includes("="))
            j++;
        else
            break;
    }
    return wrapper.endsWith("timeout") ? j + 1 : j;
}
// A leading `VAR=value` word sets a variable for the command after it, as `env VAR=value` does.
const ASSIGN = /^[A-Za-z_][A-Za-z0-9_]*=/;
// The index after an assignment word at `j`: a value with `$( … )` or backticks inside double quotes is several
// tokens (its code stays live), then the word's rest.
function pastAssign(toks, j) {
    let k = j + 1;
    while (toks[k]?.sub === 1) {
        let open = 0;
        for (; k < toks.length; k++) {
            const s = toks[k]?.sub;
            if (s === 1)
                open++;
            else if (s === 2 && --open === 0) {
                k++;
                break;
            }
        }
        if (word(toks, k))
            k++;
    }
    return k;
}
// The command word a command runs, past its assignments and wrappers: an index, or -1.
function resolve(toks, from) {
    let j = from;
    for (let tk = word(toks, j); tk; tk = word(toks, j)) {
        if (ASSIGN.test(tk.w)) {
            j = pastAssign(toks, j);
            continue;
        }
        const b = base(tk.w);
        if (!WRAPPERS.has(b))
            return j;
        j = skipWrapper(toks, j + 1, b);
    }
    return -1;
}
const args = (toks, from) => {
    const out = [];
    for (let i = from; i < toks.length && !toks[i]?.sep; i++)
        out.push(defined(toks[i]).w);
    return out;
};
// A forge read: `gh pr view|checks|status`, `gh run view|list`, `gh api` on pulls, actions/runs, check-runs,
// commits/<x>/status, or graphql unless the call holds a mutation (a write, quoted or not).
function isRead(words) {
    // gh's repo flag may come before the subcommand: `gh -R o/r pr view 5`, `gh --repo=o/r pr view 5`.
    let k = 0;
    while (words[k]?.startsWith("-"))
        k += words[k] === "-R" || words[k] === "--repo" ? 2 : 1;
    const [a, b, ...more] = words.slice(k);
    if (a === "pr")
        return b === "view" || b === "checks" || b === "status";
    if (a === "run")
        return b === "view" || b === "list";
    if (a !== "api")
        return false;
    const all = [b ?? "", ...more].join(" ");
    return (/\b(?:pulls|actions\/runs|check-runs)\b|commits\/[^\s/]+\/status\b/.test(all) ||
        (/\bgraphql\b/.test(all) && !/mutation/i.test(all)));
}
const SLEEPS = new Set(["sleep", "start-sleep"]);
const BASH_SHELLS = new Set(["bash", "sh", "zsh", "dash", "ksh"]);
const PS_SHELLS = new Set(["pwsh", "powershell", "pwsh.exe", "powershell.exe"]);
const WATCH_VALUE = new Set(["-n", "--interval"]);
const BASH_C = /^-[a-z]*c$/;
const PS_C = /^-(?:c|command)$/i;
// The quoted payloads a command runs: `sh -c [--] '…'`, `eval '…'`, `pwsh -Command "…"`.
function payloadsOf(toks, j, b) {
    const out = [];
    if (b === "eval") {
        for (let k = j + 1; word(toks, k); k++) {
            const q = toks[k]?.q;
            if (q !== undefined)
                out.push(q);
        }
        return out;
    }
    const ps = PS_SHELLS.has(b);
    if (!ps && !BASH_SHELLS.has(b))
        return out;
    for (let k = j + 1; word(toks, k); k++) {
        if (!(ps ? PS_C : BASH_C).test(toks[k]?.w ?? ""))
            continue;
        const n = word(toks, k + 1)?.w === "--" ? k + 2 : k + 1;
        const q = word(toks, n)?.q;
        // PowerShell's escape is the backtick (`$ is $).
        if (q !== undefined)
            out.push(ps ? q.replace(/`([\s\S])/g, "$1") : q);
    }
    return out;
}
// `watch [options] <command>`: the command's words, quoted or not.
function watchTail(toks, j) {
    let k = j + 1;
    while (word(toks, k)?.w.startsWith("-"))
        k += WATCH_VALUE.has(toks[k]?.w ?? "") ? 2 : 1;
    const tail = [];
    for (let tk = word(toks, k); tk; tk = word(toks, ++k))
        tail.push(tk.q ?? tk.w);
    return tail.join(" ");
}
// Matching `(`/`)` and `{`/`}` token indexes (-1: none).
function pairs(toks) {
    const pair = new Int32Array(toks.length).fill(-1);
    const parens = [];
    const braces = [];
    toks.forEach((tk, i) => {
        if (!tk.sep)
            return;
        const open = tk.t === "(" ? parens : tk.t === "{" ? braces : undefined;
        if (open)
            open.push(i);
        const stack = tk.t === ")" ? parens : tk.t === "}" ? braces : undefined;
        const o = stack?.pop();
        if (o !== undefined) {
            pair[o] = i;
            pair[i] = o;
        }
    });
    return pair;
}
const BASH_LOOPS = new Set(["while", "until", "for", "select"]);
const PS_LOOPS = new Set(["foreach", "while", "for"]);
function analyze(src, depth) {
    const toks = tokenize(src);
    const cmd = positions(toks);
    const n = toks.length;
    const sleeps = new Int32Array(n + 1);
    const reads = new Int32Array(n + 1);
    const found = { poll: false, watch: false, read: false, sleep: false };
    const nested = (payload) => depth < 3 ? analyze(payload, depth + 1) : undefined;
    const merge = (f) => {
        found.poll ||= f?.poll ?? false;
        found.watch ||= f?.watch ?? false;
        found.read ||= f?.read ?? false;
        found.sleep ||= f?.sleep ?? false;
    };
    toks.forEach((tk, i) => {
        let sleep = 0;
        let read = 0;
        const j = cmd[i] ? resolve(toks, i) : -1;
        if (j >= 0) {
            const b = base(defined(toks[j]).w);
            if (SLEEPS.has(b))
                sleep = 1;
            else if (b === "gh" && isRead(args(toks, j + 1)))
                read = 1;
            else if (b === "watch") {
                const inner = nested(watchTail(toks, j));
                found.watch ||= inner?.read ?? false;
            }
            else
                for (const p of payloadsOf(toks, j, b))
                    merge(nested(p));
        }
        sleeps[i + 1] = defined(sleeps[i]) + sleep;
        reads[i + 1] = defined(reads[i]) + read;
    });
    found.read ||= defined(reads[n]) > 0;
    found.sleep ||= defined(sleeps[n]) > 0;
    const holds = (from, to) => defined(sleeps[to + 1]) > defined(sleeps[from]) &&
        defined(reads[to + 1]) > defined(reads[from]);
    const pair = pairs(toks);
    const end = (open) => (pair[open] ?? -1) >= 0 ? defined(pair[open]) : n - 1;
    const skipNewlines = (from) => {
        let i = from;
        while (toks[i]?.t === "\n")
            i++;
        return i;
    };
    // `while|until|for|foreach (…)` then a `{` block is PowerShell's; otherwise the parens are a bash subshell.
    const psBlock = (i) => {
        if (toks[i + 1]?.t !== "(")
            return -1;
        const block = skipNewlines(end(i + 1) + 1);
        return toks[block]?.t === "{" ? block : -1;
    };
    let bashDepth = 0;
    let outer = 0;
    for (let i = 0; i < n && !found.poll; i++) {
        if (!cmd[i])
            continue;
        const t = defined(toks[i]).t;
        const lower = t.toLowerCase();
        const block = PS_LOOPS.has(lower) ? psBlock(i) : -1;
        if (block >= 0) {
            found.poll = holds(i, end(block));
        }
        else if (lower === "do" && toks[skipNewlines(i + 1)]?.t === "{") {
            // PowerShell `do { … } until|while (…)`.
            const open = skipNewlines(i + 1);
            const tail = skipNewlines(end(open) + 1);
            const l = toks[tail]?.t.toLowerCase();
            if ((l === "until" || l === "while") && toks[tail + 1]?.t === "(")
                found.poll = holds(i, end(tail + 1));
        }
        else if (BASH_LOOPS.has(t)) {
            if (bashDepth++ === 0)
                outer = i;
        }
        else if (t === "done" && bashDepth > 0 && --bashDepth === 0) {
            found.poll = holds(outer, i);
        }
    }
    return found;
}
// A command the scan reads: not over the cap, and the scan itself never fails it.
const check = (command, pick) => {
    if (command.length > CAP)
        return false;
    try {
        return pick(analyze(command, 0));
    }
    catch {
        return false;
    }
};
// A loop that sleeps and reads the forge, both inside it (its condition or body, up to its `done` or closing brace).
export const pollLoop = (command) => check(command, (f) => f.poll);
// `watch` re-running a forge read, the read quoted or not.
export const watchRead = (command) => check(command, (f) => f.watch);
// A sleep command and a forge read command, anywhere in the command.
export const sleepRead = (command) => check(command, (f) => f.sleep && f.read);
