import { DECODERS, basename, scanResult } from "./scan.mjs";
import { commandWords } from "./wrappers.mjs";
import { payloadsOf } from "./payloads.mjs";
import { MAX_SHELL_DEPTH } from "../constants.mjs";
/** Analyze a shell command recursively up to `MAX_SHELL_DEPTH` payload levels. */
export function analyze(src, depth = 0) {
    const commands = scanResult(src);
    if (!commands)
        return { commands: [], opaque: true };
    let opaque = false;
    commands.forEach((cmd, i) => {
        const prev = cmd.sep === "|" || cmd.sep === "|&" ? commands[i - 1] : null;
        const name = commandWords(cmd.words)[0]?.val ?? "";
        const args = commandWords(cmd.words)
            .slice(1)
            .map((w) => w.val);
        // A decoder in a pipeline: what it decodes cannot be read, so a shell it feeds is opaque.
        cmd.decoder =
            (prev?.decoder ?? false) ||
                (DECODERS.test(basename(name)) &&
                    args.some((a) => /^(?:-d|--decode|-D|-r|-base64)$/.test(a)));
        const found = payloadsOf(cmd, prev);
        if (found.opaque)
            opaque = true;
        cmd.payloads = found.payloads.map((p) => {
            if (depth + 1 > MAX_SHELL_DEPTH) {
                opaque = true;
                return { ...p, analysis: { commands: [], opaque: true } };
            }
            const analysis = analyze(p.text, depth + 1);
            if (analysis.opaque)
                opaque = true;
            return { ...p, analysis };
        });
    });
    return { commands, opaque };
}
/** Return every simple command in an analysis, payloads included, depth-first in order. */
export function units(analysis, ctx = {
    remote: false,
    host: undefined,
    injected: false,
    depth: 0,
}) {
    const out = [];
    const siblings = analysis.commands.filter((c) => !c.keyword).length;
    for (const cmd of analysis.commands) {
        out.push({ cmd, ...ctx, siblings });
        for (const p of cmd.payloads) {
            out.push(...units(p.analysis, {
                remote: ctx.remote || Boolean(p.remote),
                host: p.host ?? ctx.host,
                injected: ctx.injected || Boolean(p.injected),
                depth: ctx.depth + 1,
                kind: p.kind,
            }));
        }
    }
    return out;
}
