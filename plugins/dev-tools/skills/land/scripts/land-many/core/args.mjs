// argv and environment in, one validated Config out (or undefined: usage, exit 2).
import { nonEmpty } from "../../forge-watch/core/args.mjs";
export const USAGE = "usage: land-many [--interval <1-3600 s>] [--timeout <1-86400 s>] <pr>...";
/** A plain decimal integer from 1 to `max`: no sign, no leading zero, no whitespace. */
function whole(value, max) {
    if (!/^[1-9][0-9]{0,4}$/.test(value))
        return undefined;
    const n = Number(value);
    return n <= max ? n : undefined;
}
export function parseArgs(argv, env) {
    let interval = nonEmpty(env.LAND_MANY_INTERVAL) ?? "30";
    let timeout = nonEmpty(env.LAND_MANY_TIMEOUT) ?? "7200";
    const requeues = nonEmpty(env.LAND_MANY_REQUEUES) ?? "2";
    const prs = [];
    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i] ?? "";
        if (arg === "--interval" || arg === "--timeout") {
            const value = argv[++i];
            if (value === undefined)
                return undefined;
            if (arg === "--interval")
                interval = value;
            else
                timeout = value;
        }
        else if (/^[1-9][0-9]*$/.test(arg))
            prs.push(arg);
        else
            return undefined;
    }
    const seconds = whole(interval, 3600);
    const limit = whole(timeout, 86400);
    if (prs.length === 0 || seconds === undefined || limit === undefined) {
        return undefined;
    }
    if (!/^[0-9]$/.test(requeues))
        return undefined;
    return { prs, interval: seconds, timeout: limit, requeues: Number(requeues) };
}
