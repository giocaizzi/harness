import { defined } from "../command/util.mjs";
import { executable } from "../command/analysis.mjs";
import { isTempPath } from "../command/temp-paths.mjs";
import { FD_DUP, expandPath, inDir, segments } from "../command/segments.mjs";
import { plainArgs } from "./deletes.mjs";
// Shell writes to a file the agent could make with its edit tool, which the post-edit lint and the docs and skill hints
// never see: `sed -i`, `perl -pi`, inline Python or Node that writes a file, and `echo`, `printf`, `cat` (a heredoc
// too), `tee` or PowerShell's Set-Content, Add-Content, Out-File into a file. A write to /dev/*, an fd, `$null` or a
// temp path is not an edit.
const IN_PLACE = /(?:^|[\s;&|(])(?:sed\s(?:[^;&|\n]*\s)?(?:-[Enrsuz]*[iI]|--in-place)|perl\s(?:[^;&|\n]*\s)?-[0-9aelnpsw]*i)/;
const PY_INLINE = /(?:^|[\s;&|(/])python[\d.]*(?:\s+-\w+)*\s+(?:-c\b|-?\s*<<)/;
const PY_WRITE = /\bopen\(((?:[^()]|\([^()]*\))*?),\s*(?:mode\s*=\s*)?['"][rbtU]*[wax+]|\bPath\(((?:[^()]|\([^()]*\))*?)\)\s*\.\s*(?:write_text|write_bytes|open\(\s*['"][rbtU]*[wax+])/g;
const NODE_INLINE = /(?:^|[\s;&|(/])(?:(?:node|bun)(?:\s+-[\w-]+)*\s+(?:-e\b|--eval\b|-p\b|--print\b|-?\s*<<)|deno\s+eval\b)/;
const NODE_WRITE = /\b(?:writeFileSync|appendFileSync|writeFile|appendFile|createWriteStream)\(\s*((?:[^(),]|\([^()]*\))+?)\s*[,)]/g;
const WRITERS = /^(?:echo|printf|cat|write-output)$/i;
const PS_WRITERS = /^(?:set-content|add-content|out-file)$/i;
export const NOT_A_FILE = /^(?:\/dev\/\w+|\$null|nul)$/i;
const IN_PLACE_CMD = /^(?:sudo\s+)?(sed|perl)\b(.*)$/;
// The files an in-place `sed -i`/`perl -pi` edits: its operands without the script (the first operand, unless the
// script came with -e/-f). An empty list means "unread", which counts as an edit.
export function inPlaceFiles(tool, rest) {
    const words = rest.trim().split(/\s+/).filter(Boolean);
    const operands = [];
    let script = false;
    for (let i = 0; i < words.length; i++) {
        const w = defined(words[i]);
        if (/^-(?:e|f|-expression|-file)$/.test(defined(w)) ||
            (tool === "perl" && /^-[\w]*e$/.test(defined(w)))) {
            script = true;
            i++;
        }
        else if (!defined(w).startsWith("-") && w !== '""')
            operands.push(w);
    }
    return script ? operands : operands.slice(1);
}
const regexPairs = [
    [PY_INLINE, PY_WRITE],
    [NODE_INLINE, NODE_WRITE],
];
export function shellEdit(command, env = {}) {
    const code = executable(command);
    const fileTarget = (t) => !NOT_A_FILE.test(t) && !isTempPath(t, env);
    for (const [inline, write] of regexPairs) {
        if (!inline.test(code))
            continue;
        for (const m of command.matchAll(write)) {
            const lit = /^\s*(['"`])([^'"`$]*)\1\s*$/.exec(defined(m[1] ?? m[2]));
            if (!lit || fileTarget(expandPath(defined(lit[2]), {}, env)))
                return true;
        }
    }
    // Every write target in the directory and with the variables of its own command (`cd /tmp/x && cat > f`).
    for (const { code: c, dir, remote, resolve } of segments(command, env)) {
        if (remote)
            continue;
        const at = (t) => inDir(dir, resolve(t));
        const seg = c
            .replace(FD_DUP, " ")
            .replace(/&>/g, ">")
            .replace(/<<-?\S*/g, " ")
            .trim();
        const inPlace = IN_PLACE.test(` ${seg}`) && IN_PLACE_CMD.exec(seg);
        if (inPlace) {
            const files = inPlaceFiles(defined(inPlace[1]), defined(inPlace[2]));
            if (!files.length || files.map(at).some(fileTarget))
                return true;
            continue;
        }
        const words = seg.split(/\s+/).filter((w) => !/^\w+=/.test(w));
        const cmd = words[0] === "sudo" ? words[1] : words[0];
        if (!cmd)
            continue;
        let targets = [];
        if (WRITERS.test(cmd))
            targets = [...seg.matchAll(/(?:^|\s)1?>>?\|?\s*([^\s;&|<>]+)/g)].map((m) => defined(m[1]));
        else if (/^tee$/i.test(cmd))
            targets = plainArgs(seg.replace(/^.*?\btee\b/i, ""));
        else if (PS_WRITERS.test(cmd)) {
            const rest = seg.replace(new RegExp(`^.*?\\b${cmd}\\b`, "i"), "");
            const named = /\s-(?:file)?path\s+(\S+)|\s-literalpath\s+(\S+)/i.exec(rest);
            targets = named
                ? [defined(named[1] ?? named[2])]
                : plainArgs(rest).slice(0, 1);
        }
        if (targets.map(at).some(fileTarget))
            return true;
    }
    return false;
}
