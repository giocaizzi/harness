import { ASSIGNMENT, basename } from "./scan.mjs";
import { KEYWORD_NEXT, requote } from "./payloads.mjs";
import { reservedEnd } from "./reserved.mjs";
import { WRAPPERS, WRAPPER_OPTIONS } from "../constants.mjs";
// One long option of a wrapper (`--name`, `--name=value`, or a unique prefix of a name): { name, words, value }, or
// null when the wrapper has no such option.
function longOption(spec, words, k) {
    const word = words[k];
    if (!word)
        return null;
    const v = word.val;
    const eq = v.indexOf("=");
    const given = v.slice(2, eq < 0 ? v.length : eq);
    let name = Object.hasOwn(spec.long, given) ? given : null;
    if (name === null) {
        const found = Object.keys(spec.long).filter((n) => n.startsWith(given));
        if (!given || found.length !== 1)
            return null;
        name = found[0] ?? null;
    }
    if (name === null)
        return null;
    if (eq >= 0)
        return {
            name,
            words: 1,
            value: { ...word, val: v.slice(eq + 1), raw: word.raw },
        };
    return spec.long[name]
        ? { name, words: 2, value: words[k + 1] }
        : { name, words: 1 };
}
// One cluster of short options (`-nE`, `-Eu root`, `-oL`): { words, letters, opt, value } where `opt` is the letter that
// took a value, glued or the next word; `unsure` when a letter is not one of the wrapper's options.
function shortOptions(spec, words, k) {
    const word = words[k];
    const v = word?.val ?? "";
    const letters = [];
    for (let i = 1; i < v.length; i++) {
        const c = v[i] ?? "";
        letters.push(c);
        if (spec.value.includes(c)) {
            if (i + 1 < v.length && word)
                return {
                    words: 1,
                    letters,
                    opt: c,
                    value: { ...word, val: v.slice(i + 1) },
                };
            return { words: 2, letters, opt: c, value: words[k + 1] };
        }
        if (spec.optional.includes(c))
            return { words: 1, letters };
        if (!spec.flag.includes(c))
            return { words: 1, letters, unsure: true };
    }
    return { words: 1, letters };
}
/** Unwrap reserved words at command position (`then`, `{`, `!`, `do`, …), prefix assignments and wrapper commands
 * (`sudo`, `env`, `timeout`, ...) from `words`. `heads` index into `words`. */
export function wrapped(words) {
    let k = reservedEnd(words);
    const heads = [];
    let unsure = false;
    while (k < words.length && ASSIGNMENT.test(words[k]?.val ?? ""))
        k++;
    while (k < words.length && WRAPPERS.has(basename(words[k]?.val ?? ""))) {
        const name = basename(words[k]?.val ?? "");
        const spec = WRAPPER_OPTIONS[name];
        if (!spec)
            break;
        heads.push(k++);
        let ended = false;
        let exec = false;
        while (k < words.length) {
            const current = words[k];
            if (!current)
                break;
            const v = current.val;
            if (spec.assign && ASSIGNMENT.test(v) && !(ended && name === "sudo"))
                k++;
            else if (v === "-" &&
                name === "env" &&
                (!ended || words[k - 1]?.val === "--")) {
                // env's lone `-` is -i, also as the first word after `--` (GNU env); anywhere else it is the command.
                k++;
            }
            else if (ended || !v.startsWith("-") || v === "-")
                break;
            else if (v === "--") {
                ended = true;
                k++;
            }
            else if (spec.numeric && /^-[-+]?\d/.test(v))
                k++;
            else {
                const o = v.startsWith("--")
                    ? longOption(spec, words, k)
                    : shortOptions(spec, words, k);
                if (!o || o.unsure) {
                    unsure = true;
                    k++;
                    continue;
                }
                const nextWord = words[k + 1];
                // sudo's `-h` alone is a host when a plain word follows (sudo's own rule), else help.
                if (name === "sudo" &&
                    v === "-h" &&
                    nextWord &&
                    !nextWord.val.startsWith("-") &&
                    !ASSIGNMENT.test(nextWord.val))
                    o.words = 2;
                if (o.name === "exec" || o.letters?.includes("x"))
                    exec = true;
                if (spec.split && (o.name === "split-string" || o.opt === "S")) {
                    // env -S: its value is split into words that run ahead of the rest, options and assignments included.
                    const rest = words.slice(k + o.words);
                    const text = `env ${o.value?.val ?? ""}${rest.length ? ` ${requote(rest.map((w) => w.val))}` : ""}`;
                    return {
                        words: [],
                        heads,
                        payload: { text, words: [o.value ?? current, ...rest] },
                        unsure,
                    };
                }
                k += o.words;
            }
        }
        for (let p = 0; p < spec.pos && k < words.length; p++)
            k++;
        if (spec.priority && /^\d+$/.test(words[k]?.val ?? ""))
            k++;
        // `time` is a shell keyword: a group or a negation may follow it (`time -p { …; }`, `time ! …`), and the command is in it.
        if (spec.keyword)
            while (k < words.length &&
                KEYWORD_NEXT.has(words[k]?.val ?? "") &&
                !words[k]?.quoted)
                k++;
        if (spec.shell && !exec) {
            // watch runs its words joined with spaces through `sh -c`.
            const rest = words.slice(k);
            return {
                words: [],
                heads,
                payload: rest.length
                    ? { text: rest.map((w) => w.val).join(" "), words: rest }
                    : null,
                unsure,
            };
        }
    }
    if (k < words.length)
        heads.push(k);
    return { words: words.slice(k), heads, payload: null, unsure };
}
/** Return the words of a simple command after reserved words, prefix assignments and wrappers (`sudo`, `env`, `xargs`, ...). */
export const commandWords = (words) => wrapped(words).words;
