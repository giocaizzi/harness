import { commandWords, wrapped } from "./wrappers.mjs";
import { basename } from "./scan.mjs";
import { SHELLS, POWERSHELLS } from "../constants.mjs";
const ESCAPE_CHARS = {
    n: "\n",
    t: "\t",
    r: "\r",
    a: "\x07",
    b: "\b",
    e: "\x1b",
    f: "\f",
    v: "\v",
};
// ANSI-C quoting ($'…'), as printf reads its format: the common escapes.
function ansiC(s) {
    return s.replace(/\\(x[0-9a-fA-F]{1,2}|[0-7]{1,3}|.)/g, (_m, e) => {
        if (e.startsWith("x"))
            return String.fromCharCode(parseInt(e.slice(1), 16));
        if (/^[0-7]/.test(e))
            return String.fromCharCode(parseInt(e, 8));
        return ESCAPE_CHARS[e] ?? e;
    });
}
export const KEYWORD_NEXT = new Set(["{", "!", "if", "while", "until"]);
// ssh options that take a value (OpenSSH): everything else is a flag.
const SSH_VALUE = new Set([
    "-b",
    "-c",
    "-D",
    "-E",
    "-e",
    "-F",
    "-I",
    "-i",
    "-J",
    "-L",
    "-l",
    "-m",
    "-O",
    "-o",
    "-p",
    "-Q",
    "-R",
    "-S",
    "-W",
    "-w",
    "-B",
]);
const EXEC_VALUE = new Set([
    "-e",
    "--env",
    "-u",
    "--user",
    "-w",
    "--workdir",
    "--env-file",
    "-c",
    "--container",
    "-n",
    "--namespace",
    "--detach-keys",
]);
// Re-quotes argv words as one command line: a word with anything a shell would split or expand is single-quoted.
export const requote = (words) => words
    .map((w) => /^[\w./@%+=:,~-]+$/.test(w) ? w : `'${w.replace(/'/g, `'\\''`)}'`)
    .join(" ");
const escapes = (text) => /\\[$`]/.test(text) ? "escaped" : true;
const expands = (ws) => {
    const outside = ws.map((w) => w.raw.replace(/'[^']*'/g, "")).join(" ");
    return /[$`]/.test(outside) ? escapes(outside) : false;
};
export function payloadsOf(cmd, prev) {
    const out = [];
    let opaque = false;
    // Substitutions run first, in this shell. One that is the whole value of an assignment, double-quoted
    // (`TOKEN="$(keyring read)" ./deploy`), injects a value into an environment, never into output.
    for (const w of cmd.words) {
        const injected = /^[A-Za-z_]\w*="\$\([\s\S]*\)"$/.test(w.raw) && w.substs.length === 1;
        for (const s of w.substs)
            out.push({ kind: "subst", text: s.text, injected });
    }
    const run = wrapped(cmd.words);
    if (run.unsure)
        opaque = true;
    if (run.payload)
        out.push({
            kind: "shell",
            text: run.payload.text,
            expanded: expands(run.payload.words),
        });
    const words = run.words;
    const name = words[0] ? basename(words[0].val) : "";
    const args = words.slice(1);
    if (SHELLS.has(name)) {
        let c = false;
        let k = 0;
        for (; k < args.length; k++) {
            const a = args[k]?.val ?? "";
            if (a === "--") {
                k++;
                break;
            }
            if (!/^[-+]/.test(a))
                break;
            if (/^-[a-zA-Z]*c[a-zA-Z]*$/.test(a))
                c = true;
            if (/^[-+]o$|^[-+]O$|^--(?:rcfile|init-file)$/.test(a))
                k++;
        }
        const targetArg = args[k];
        if (c && targetArg)
            out.push({
                kind: "shell",
                text: targetArg.val,
                expanded: expands([targetArg]),
            });
        else if (!c && !args.slice(k).length) {
            for (const body of cmd.heredocs)
                out.push({ kind: "shell", text: body, expanded: escapes(body) });
            if (prev) {
                const from = commandWords(prev.words);
                const fromName = from[0] ? basename(from[0].val) : "";
                if (prev.decoder)
                    opaque = true;
                else if (fromName === "echo")
                    out.push({
                        kind: "shell",
                        text: from
                            .slice(1)
                            .filter((w) => !/^-[neE]+$/.test(w.val))
                            .map((w) => w.val)
                            .join(" "),
                        expanded: escapes(from.map((w) => w.raw).join(" ")),
                    });
                else if (fromName === "printf")
                    out.push({
                        kind: "shell",
                        text: ansiC(from[1]?.val ?? ""),
                        expanded: escapes(from[1]?.raw ?? ""),
                    });
                else if (fromName === "cat" && prev.heredocs.length)
                    for (const body of prev.heredocs)
                        out.push({
                            kind: "shell",
                            text: body,
                            expanded: escapes(body),
                        });
            }
        }
    }
    else if (name === "eval" ||
        name === "iex" ||
        name === "invoke-expression") {
        const from = prev ? commandWords(prev.words) : [];
        const fromName = from[0] ? basename(from[0].val) : "";
        if (args.length) {
            out.push({
                kind: "shell",
                text: args.map((w) => w.val).join(" "),
                expanded: expands(args),
            });
        }
        else if (fromName === "echo") {
            out.push({
                kind: "shell",
                text: from
                    .slice(1)
                    .filter((w) => !/^-[neE]+$/.test(w.val))
                    .map((w) => w.val)
                    .join(" "),
                expanded: escapes(from.map((w) => w.raw).join(" ")),
            });
        }
    }
    else if (POWERSHELLS.has(name)) {
        const k = args.findIndex((w) => /^-(?:c|command)$/i.test(w.val));
        if (args.some((w) => /^-(?:e|ec|enc|encodedcommand)$/i.test(w.val)))
            opaque = true;
        else if (k >= 0)
            out.push({
                kind: "shell",
                text: args
                    .slice(k + 1)
                    .map((w) => w.val)
                    .join(" "),
                expanded: true,
            });
    }
    else if (name === "cmd" || name === "cmd.exe") {
        const k = args.findIndex((w) => /^\/[ck]$/i.test(w.val));
        if (k >= 0)
            out.push({
                kind: "shell",
                text: args
                    .slice(k + 1)
                    .map((w) => w.val)
                    .join(" "),
                expanded: true,
            });
    }
    else if (name === "ssh") {
        let k = 0;
        while (k < args.length && (args[k]?.val.startsWith("-") ?? false))
            k += SSH_VALUE.has(args[k]?.val ?? "") ? 2 : 1;
        const host = args[k]?.val;
        const rest = args
            .slice(k + 1)
            .map((w) => w.val)
            .join(" ");
        if (host && rest)
            out.push({
                kind: "ssh",
                text: rest,
                remote: true,
                host: host.replace(/^.*@/, ""),
                expanded: expands(args.slice(k + 1)),
            });
        else if (host)
            for (const body of cmd.heredocs)
                out.push({
                    kind: "ssh",
                    text: body,
                    remote: true,
                    host: host.replace(/^.*@/, ""),
                    expanded: escapes(body),
                });
    }
    else if (["docker", "podman", "nerdctl", "kubectl", "oc"].includes(name)) {
        let k = args.findIndex((w) => w.val === "exec");
        if (k >= 0) {
            if (name === "kubectl" || name === "oc") {
                const dash = args.findIndex((w) => w.val === "--");
                k = dash;
            }
            else {
                k++;
                while (k < args.length && (args[k]?.val.startsWith("-") ?? false))
                    k += EXEC_VALUE.has(args[k]?.val ?? "") ? 2 : 1;
            }
            // The container's files are not this machine's: judged like a remote host.
            const container = name === "kubectl" || name === "oc"
                ? args
                    .slice(args.findIndex((w) => w.val === "exec") + 1)
                    .find((w) => !w.val.startsWith("-"))?.val
                : args[k]?.val;
            if (k >= 0 && args[k + 1])
                out.push({
                    kind: "exec",
                    text: requote(args.slice(k + 1).map((w) => w.val)),
                    remote: true,
                    host: `${name}:${container ?? ""}`,
                    expanded: expands(args.slice(k + 1)),
                });
        }
    }
    return { payloads: out, opaque };
}
