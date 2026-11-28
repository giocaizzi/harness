import { analysis } from "../command/analysis.mjs";
import { DECLARE_WORDS } from "../command/segments.mjs";
import { defined } from "../command/util.mjs";
import { units } from "../shell.mjs";
// GUARD_UNATTENDED as a command sets it for this machine (`export GUARD_UNATTENDED=1`, a prefix
// `GUARD_UNATTENDED=1 cmd`, `env GUARD_UNATTENDED=1 cmd`): true when on (1, true, on), false for any other value or
// `unset GUARD_UNATTENDED`, null when the command does not set it. Only words in assignment position count, so a commit message or an echo
// naming it does not; another host's or a container's setting is not this session's.
export function unattendedSet(command) {
    let set = null;
    for (const { cmd, remote } of units(analysis(command))) {
        if (remote)
            continue;
        const words = cmd.words.map((w) => w.val);
        if (words[0] === "unset" && words.includes("GUARD_UNATTENDED"))
            set = false;
        for (let k = DECLARE_WORDS.test(words[0] ?? "") ? 1 : 0; k < words.length && /^[A-Za-z_]\w*=/.test(defined(words[k])); k++) {
            const m = /^GUARD_UNATTENDED=([\s\S]*)$/.exec(defined(words[k]));
            if (m)
                set = /^(?:1|true|on)$/i.test(defined(m[1]));
        }
    }
    return set;
}
