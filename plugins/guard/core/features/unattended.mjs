import { analysis } from "../command/analysis.mjs";
import { DECLARE_WORDS } from "../command/segments.mjs";
import { defined } from "../command/util.mjs";
import { reservedEnd, units } from "../shell.mjs";
const ON = /^(?:1|true|on)$/i;
// PowerShell's environment drive (`$env:NAME`, `Env:NAME` as a path, `Env:\NAME`): the drive name is case-insensitive.
const PS_ASSIGN = /^\$env:GUARD_UNATTENDED(?:=([\s\S]*))?$/i;
const PS_PATH = /^env:[\\/]?GUARD_UNATTENDED$/i;
const PS_REMOVE = /^(?:remove-item|ri|rm|del|erase)$/i;
// A PowerShell value: `$true`, `$false` and `$null` are its constants; `$null` and '' remove the variable.
const psOn = (value) => ON.test(value.replace(/^\$(?=true$)/i, ""));
// GUARD_UNATTENDED as a command sets it for this machine: true when on (1, true, on), false for any other value or a
// removal, null when the command does not set it. POSIX: `export GUARD_UNATTENDED=1`, a prefix `GUARD_UNATTENDED=1 cmd`,
// `env GUARD_UNATTENDED=1 cmd`, `unset GUARD_UNATTENDED`. PowerShell: `$env:GUARD_UNATTENDED='1'` (also with spaces
// around `=`), `Remove-Item Env:GUARD_UNATTENDED` (or its aliases `ri`, `rm`, `del`, `erase`). Only words in command or
// assignment position count, past reserved words (`then export …`, `{ $env:… }`), so a commit message or an echo naming
// it does not; another host's or a container's setting is not this session's.
export function unattendedSet(command) {
    let set = null;
    for (const { cmd, remote } of units(analysis(command))) {
        if (remote)
            continue;
        const words = cmd.words.slice(reservedEnd(cmd.words)).map((w) => w.val);
        const head = words[0] ?? "";
        if (head === "unset" && words.includes("GUARD_UNATTENDED"))
            set = false;
        if (PS_REMOVE.test(head) && words.slice(1).some((w) => PS_PATH.test(w)))
            set = false;
        const ps = PS_ASSIGN.exec(head);
        if (ps) {
            if (ps[1] !== undefined)
                set = psOn(ps[1]);
            else if (words[1] === "=")
                set = psOn(words[2] ?? "");
        }
        for (let k = DECLARE_WORDS.test(head) ? 1 : 0; k < words.length && /^[A-Za-z_]\w*=/.test(defined(words[k])); k++) {
            const m = /^GUARD_UNATTENDED=([\s\S]*)$/.exec(defined(words[k]));
            if (m)
                set = ON.test(defined(m[1]));
        }
    }
    return set;
}
