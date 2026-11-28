import { ABS_DIR, UNKNOWN_DIR, segments } from "../command/segments.mjs";
import { defined } from "../command/util.mjs";
import { globMatches } from "./gh-obfuscation.mjs";
import { dropReserved, dynamicText } from "./label-guard.mjs";
import { NOT_A_FILE, inPlaceFiles } from "./shell-edit.mjs";
import { commandWords } from "../shell.mjs";
// A shell write, in a registered run, to a protected path (#213): `protect.globs` (the floor `rules.run.protectedPaths`
// plus AGENT_RUN_PROTECTED_PATHS, never waived) and `protect.registered` (the registration's globs), each over paths relative to the repo root (`protect.root`; the cwd when unknown). Writes are output redirections of any command, `tee`, `sed -i`/`perl -pi`, Set-Content, Add-Content,
// Out-File and Tee-Object, the operands of rm, Remove-Item and their aliases, the sources and destination of mv and
// Move-Item, and the destination of cp and Copy-Item (a destination also as `<dest>/<source name>`, a directory it may
// be). Removing or moving away a directory above a protected path counts (`rm -rf .github`, `rm -rf .`), along a
// glob's literal leading segments only (`**/*.tf` puts no directory above it). Letter case is ignored, as macOS and
// Windows do. A target the shell globs is matched as a glob (`.g*` may name `.github`; a leading `*` or `?` never names
// a dot file), a brace list is expanded (one group a level, 64 words at most), and one whose start is a variable or a
// `cd` not followed is matched by the rest of its path anywhere (`$ROOT/.github/x`). A registered glob is waived for
// `protect.exempt` (the registration's exemptions, e.g. files inside a run directory) when the normalised path is spelled out;
// a glob in `protect.globs` (the floor, AGENT_RUN_PROTECTED_PATHS) is never waived. A command that may write fails
// closed past the limits (`rules.run.protectedLimits`: targets, characters, milliseconds) or when the check throws,
// since a hook that times out or emits nothing lets the command through; globs past the limits are ignored. Returns { target } (the first protected target as written), { unsure } (a limit it hit) or null.
const PROTECT_RM = /^(?:rm|rmdir|unlink|remove-item|ri|del|erase|rd)$/;
const PROTECT_MV = /^(?:mv|move-item|mi|move)$/;
const PROTECT_CP = /^(?:cp|copy-item|ci|copy|cpi)$/;
const PROTECT_PS = /^(?:set-content|add-content|out-file|tee-object|sc|ac)$/;
const SEG_GLOB = /[*?[]/;
const posixPath = (p) => p.replace(/\\/g, "/");
function normalizeSegments(path) {
    const out = [];
    for (const s of path.split("/")) {
        if (!s || s === ".")
            continue;
        if (s === "..") {
            if (!out.length || out.at(-1) === "..")
                out.push("..");
            else
                out.pop();
        }
        else
            out.push(s);
    }
    return out;
}
// The repo-relative segments of a target: { segs } from the root, { segs, suffix: true } when its start is unknown,
// or null outside the repo.
function repoSegments(target, dir, protect) {
    const p = posixPath(target);
    const cwdRel = protect.root && protect.cwd
        ? relativeTo(posixPath(protect.root), posixPath(protect.cwd))
        : [];
    // A first segment that is only a variable or `~user` is dropped; one with text after the variable stays (`$P.github`).
    if (/^[$~%`]/.test(p)) {
        const segs = normalizeSegments(p);
        return {
            segs: /^(?:\$(?:\{[^}]*\}|\w+|\([^)]*\))|%\w+%|~[\w.-]*|`[^`]*`)$/.test(segs[0] ?? "")
                ? segs.slice(1)
                : segs,
            suffix: true,
        };
    }
    // An absolute target is where it says, whatever directory a `cd` reached.
    if (dir === UNKNOWN_DIR && !ABS_DIR.test(p))
        return { segs: normalizeSegments(p), suffix: true };
    const full = dir && !ABS_DIR.test(p) ? `${posixPath(dir).replace(/\/+$/, "")}/${p}` : p;
    if (ABS_DIR.test(full)) {
        if (!protect.root)
            return { segs: normalizeSegments(full), suffix: true };
        return relativeTo(posixPath(protect.root), full.replace(/^\/(?=[a-z]:)/i, ""), true);
    }
    const segs = normalizeSegments([...cwdRel, ...full.split("/")].join("/"));
    // Above the root (`..`) holds the whole repo; beside it (`../other`) is outside.
    if (segs[0] === "..")
        return segs.every((x) => x === "..") ? { segs: [] } : null;
    return { segs };
}
function relativeTo(root, path, wrap = false) {
    const r = normalizeSegments(root);
    const s = normalizeSegments(path);
    const same = (a, b) => a
        .slice(0, Math.min(a.length, b.length))
        .every((x, i) => x.toLowerCase() === defined(b[i]).toLowerCase());
    const inside = r.length <= s.length && same(r, s);
    if (!wrap)
        return inside ? s.slice(r.length) : [];
    return inside
        ? { segs: s.slice(r.length) }
        : same(s, r)
            ? { segs: [] }
            : null;
}
// Whether two globs may name one word: the text before the first wildcard of each, and after the last, agree (`*.log`
// never meets `*.tf`).
function globsMayMeet(a, b) {
    const head = (g) => g.slice(0, g.search(/[*?[]/)).toLowerCase();
    const tail = (g) => g
        .slice(Math.max(g.lastIndexOf("*"), g.lastIndexOf("?"), g.lastIndexOf("]")) +
        1)
        .toLowerCase();
    const agree = (x, y, end) => end ? x.endsWith(y) || y.endsWith(x) : x.startsWith(y) || y.startsWith(x);
    return agree(head(a), head(b), false) && agree(tail(a), tail(b), true);
}
// Whether one target segment may be one protected-pattern segment.
// A variable may hold a leading dot, so only a written `*`, `?` or `[` at the start keeps a dot file out.
function segMayMatch(pat, seg) {
    const glob = seg.replace(/\$(?:\{[^}]*\}|\w+|\([^)]*\))|%\w+%|`[^`]*`/g, "*");
    if (SEG_GLOB.test(glob)) {
        if (/^[*?[]/.test(seg) && pat.startsWith("."))
            return false;
        return SEG_GLOB.test(pat)
            ? globsMayMeet(glob, pat)
            : globMatches(glob, pat.toLowerCase());
    }
    return SEG_GLOB.test(pat)
        ? globMatches(pat, glob.toLowerCase())
        : pat.toLowerCase() === glob.toLowerCase();
}
// Whether pattern segments `pat` match target segments `segs`; `above` lets the target end above a match, when every
// segment it has matched one literal leading segment of the pattern (no `**` took any). `tick` counts the work.
function patternHits(pat, segs, above, suffix, tick) {
    const memo = new Map();
    const f = (i, j) => {
        const key = i * (segs.length + 1) + j;
        if (memo.has(key))
            return defined(memo.get(key));
        tick();
        let r;
        if (j === segs.length)
            r =
                (above && i === j && !pat.slice(0, i).includes("**")) ||
                    pat.slice(i).every((p) => p === "**");
        else if (i === pat.length)
            r = false;
        else if (pat[i] === "**")
            r = f(i + 1, j) || f(i, j + 1);
        else
            r = segMayMatch(defined(pat[i]), defined(segs[j])) && f(i + 1, j + 1);
        memo.set(key, r);
        return r;
    };
    if (!suffix)
        return f(0, 0);
    // An unknown start (a variable, a `cd` not followed, an absolute path with no known root): any tail of the path.
    return segs.some((_, j) => f(0, j));
}
// The words a brace list expands to, innermost list first, a range kept as a glob and a group that is no list left as
// written; null past `limit` words or with more than `limit` groups. Iterative: a word of thousands of groups must not
// overflow the stack.
function expandBraces(text, limit = 64) {
    if ((text.match(/\{/g) ?? []).length > limit)
        return null;
    const done = [];
    const todo = [text];
    while (todo.length) {
        const word = defined(todo.pop());
        const m = [...defined(word).matchAll(/\{([^{}]*)\}/g)].find((g) => /,|\.\./.test(defined(g[1])));
        if (!m) {
            done.push(word);
            continue;
        }
        const head = defined(word).slice(0, m.index);
        const tail = defined(word).slice(m.index + m[0].length);
        for (const part of defined(m[1]).includes(",")
            ? defined(m[1]).split(",")
            : ["*"])
            todo.push(head + part + tail);
        if (done.length + todo.length > limit)
            return null;
    }
    return done;
}
const LIMITED = new Error("limited");
// A command that may write at all: an output redirection or a writer's name. Only such a command can fail closed.
const MAY_WRITE = /[>]|(?:^|[^\w-])(?:tee|sed|perl|rm|rmdir|unlink|mv|cp|move|copy|set-content|add-content|out-file|tee-object|remove-item|move-item|copy-item|ri|mi|ci|cpi|del|erase|rd|sc|ac)(?![\w-])/i;
// A shell write to a protected path.
export function protectedWrite(command, protect, env = {}, limits = { globs: 256, targets: 512, chars: 1024, ms: 2000 }) {
    // A setting past the limits is cut, not failed: globs over `chars` are dropped, then all past `globs` (the floor first,
    // so it is never cut). `protect.registered` (the registration's globs) come after and may be exempted
    // (`protect.exempt`); `protect.globs` (the floor and AGENT_RUN_PROTECTED_PATHS) never are.
    const segsOf = (g) => normalizeSegments(posixPath(g).replace(/\/$/, "/**"));
    const tagged = [
        ...protect.globs.map((g) => ({ g, base: false })),
        ...(protect.registered ?? []).map((g) => ({ g, base: true })),
    ]
        .filter((x) => x.g.length <= limits.chars)
        .slice(0, limits.globs);
    const globs = tagged.map((x) => ({ segs: segsOf(x.g), base: x.base }));
    const exempt = (protect.exempt ?? [])
        .filter((g) => g.length <= limits.chars)
        .map(segsOf);
    const until = Date.now() + limits.ms;
    let work = 0;
    let targets = 0;
    const tick = () => {
        if ((++work & 255) === 0 && Date.now() > until)
            throw LIMITED;
    };
    // One write target as written: counted, and checked for length, once however many spellings it has.
    const count = (w) => {
        if (++targets > limits.targets || w.val.length > limits.chars)
            throw LIMITED;
    };
    const hits = (target, dir, resolve, above) => {
        const at = repoSegments(resolve(target), dir, protect);
        if (at === null)
            return false;
        const hit = globs.filter((g) => patternHits(g.segs, at.segs, above, at.suffix, tick));
        if (hit.some((g) => !g.base))
            return true;
        // A registered glob is waived for the run's own files: the whole normalised path is spelled out (no wildcard, variable
        // or brace, which could stand for `..`, nor a segment ending in a dot or space, which Windows strips: `12\.. ` is `12\..`) and starts at the root, so `.factory/runs/../config.yaml` is no exemption.
        return (hit.length > 0 &&
            !(at.segs.every((x) => !/[*?[\]{}$`%~]|[. ]$/.test(x)) &&
                exempt.some((g) => patternHits(g, at.segs, false, false, tick))));
    };
    try {
        const target = scanWrites(command, env, count, hits);
        return target === null ? null : { target };
    }
    catch (e) {
        // Any failure (a limit, a stack overflow, a bug) denies a command that may write, and lets the rest through.
        if (!MAY_WRITE.test(command))
            return null;
        return {
            unsure: e === LIMITED
                ? `more than ${String(limits.targets)} write targets, one over ${String(limits.chars)} characters, a brace list of more than 64 words, or over ${String(limits.ms)} ms to check`
                : "the check failed",
        };
    }
}
// Whether an edit tool's target is a protected path: `path` is repo-relative, POSIX and already resolved (no `..`).
// True when a `globs` glob matches it, or a `registered` glob matches it and no `exempt` glob does; letter case is
// ignored, as in protectedWrite. Never throws: a failure counts as a hit.
export function protectedPathHit(path, protect, limits = { globs: 256, targets: 512, chars: 1024, ms: 2000 }) {
    try {
        const segsOf = (g) => normalizeSegments(posixPath(g).replace(/\/$/, "/**"));
        const tagged = [
            ...protect.globs.map((g) => ({ g, base: false })),
            ...(protect.registered ?? []).map((g) => ({ g, base: true })),
        ]
            .filter((x) => x.g.length <= limits.chars)
            .slice(0, limits.globs);
        const exempt = (protect.exempt ?? [])
            .filter((g) => g.length <= limits.chars)
            .map(segsOf);
        const until = Date.now() + limits.ms;
        let work = 0;
        const tick = () => {
            if ((++work & 255) === 0 && Date.now() > until)
                throw LIMITED;
        };
        const segs = normalizeSegments(posixPath(path));
        const hit = tagged.filter((x) => patternHits(segsOf(x.g), segs, false, false, tick));
        if (hit.some((x) => !x.base))
            return true;
        return (hit.length > 0 &&
            !(segs.every((x) => !/[*?[\]{}$`%~]|[. ]$/.test(x)) &&
                exempt.some((g) => patternHits(g, segs, false, false, tick))));
    }
    catch {
        return true;
    }
}
// PowerShell and cmd keep a backslash (`.github\ci.yml`) that a POSIX shell reads as an escape: both spellings count. A
// brace list the shell expands counts as each word it yields; past the limit, the command fails closed.
function spellings(w) {
    const out = [
        w.val,
        ...(w.raw.includes("\\") ? [w.raw.replace(/['"]/g, "")] : []),
    ];
    if (!w.val.includes("{") || !dynamicText(w.raw))
        return out;
    const words = expandBraces(w.val);
    if (!words)
        throw LIMITED;
    return [...out, ...words];
}
const POSIX_MOVERS = /^(?:cp|mv)$/;
function scanWrites(command, env, count, hits) {
    for (const { words, redirs = [], dir, remote, resolve } of segments(command, env)) {
        if (remote)
            continue;
        for (const w of redirs) {
            if (NOT_A_FILE.test(w.val))
                continue;
            count(w);
            for (const t of spellings(w))
                if (!NOT_A_FILE.test(defined(t)) &&
                    hits(defined(t), dir, resolve, false))
                    return t;
        }
        // Past reserved words (`then rm …`, `{ cp …`, `! tee …`), as the hidden-gh check reads them.
        const cw = commandWords(dropReserved(words));
        if (!cw.length)
            continue;
        const name = defined(cw[0])
            .val.replace(/^.*[\\/]/, "")
            .replace(/\.exe$/i, "")
            .toLowerCase();
        const inPlace = (name === "sed" &&
            cw.some((w) => /^(?:-[Enrsuz]*[iI]|--in-place)/.test(w.val))) ||
            (name === "perl" && cw.some((w) => /^-[0-9aelnpsw]*i/.test(w.val)));
        if (!(name === "tee" ||
            inPlace ||
            PROTECT_PS.test(name) ||
            PROTECT_RM.test(name) ||
            PROTECT_MV.test(name) ||
            PROTECT_CP.test(name)))
            continue;
        // Only a writer's words are counted and expanded: a read-only command never fails closed.
        for (const w of cw.slice(1))
            if (!w.val.startsWith("-"))
                count(w);
        const args = cw.slice(1).flatMap(spellings);
        const operands = args.filter((a) => !defined(a).startsWith("-"));
        let writes = [];
        let removes = [];
        if (name === "tee")
            writes = operands;
        else if (inPlace) {
            const files = inPlaceFiles(name, args.join(" "));
            writes = files.length ? files : operands;
        }
        else if (PROTECT_PS.test(name)) {
            const k = args.findIndex((a) => /^-(?:path|filepath|literalpath)$/i.test(defined(a)));
            const end = args.findIndex((x, i) => i > k && defined(x).startsWith("-"));
            writes =
                k >= 0
                    ? args.slice(k + 1, end < 0 ? undefined : end)
                    : operands.slice(0, 2);
        }
        else if (PROTECT_RM.test(name))
            removes = operands;
        else {
            let dest = null;
            const sources = [];
            for (let k = 0; k < args.length; k++) {
                const a = args[k];
                // GNU: `--target-directory` or any prefix of it down to `--t`, glued with `=` or not; a short-flag cluster
                // ending in `t` (`-rt DIR`) or holding it with its value glued (`-tDIR`, `-rtDIR`).
                const long = /^(--[a-z-]+)(?:=(.*))?$/.exec(defined(a));
                const short = POSIX_MOVERS.test(name) && /^-([A-Za-z]*?)t(.*)$/.exec(defined(a));
                if (long &&
                    defined(long[1]).length >= 3 &&
                    "--target-directory".startsWith(defined(long[1])))
                    dest = long[2] ?? args[++k] ?? null;
                else if (short && /^[a-su-zA-Z]*$/.test(defined(short[1])))
                    dest =
                        short[2] !== "" && short[2] !== undefined
                            ? short[2]
                            : (args[++k] ?? null);
                else if (/^-destination$/i.test(defined(a)))
                    dest = args[++k] ?? null;
                else if (!defined(a).startsWith("-"))
                    sources.push(defined(a));
            }
            dest ??= sources.pop() ?? null;
            if (dest !== null)
                writes = [
                    dest,
                    ...sources.map((src) => `${dest}/${String(posixPath(defined(src)).replace(/\/+$/, "").split("/").pop())}`),
                ];
            if (PROTECT_MV.test(name))
                removes = sources;
        }
        for (const t of writes)
            if (hits(t, dir, resolve, false))
                return t;
        for (const t of removes)
            if (hits(t, dir, resolve, true))
                return t;
    }
    return null;
}
