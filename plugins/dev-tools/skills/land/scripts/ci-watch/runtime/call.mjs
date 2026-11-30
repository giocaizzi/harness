/** A gh call did not return and was killed 5 s after the deadline (or after its own start, when later). */
export class Hung extends Error {
    call;
    constructor(call) {
        super(`${call} did not return`);
        this.call = call;
    }
}
const GRACE_MS = 5000;
/** When a call is killed: 5 s past the deadline, or past its own start when that is later. */
export const killAtOf = (clock, deadline) => Math.max(deadline, clock.now()) + GRACE_MS;
/** The own limit of the calls after an outcome is known (the re-read, the logs): independent of the deadline. */
export const EXTRA_LIMIT_MS = 30_000;
/**
 * A call for what comes after the outcome is known: killed after its own 30 s, and a call that hangs comes back as
 * a failed one (never `Hung`, so the known outcome and its exit code stay).
 */
export function makeExtra(deps) {
    return async (label, args) => {
        const r = await deps.gh.run(args, deps.clock.now() + EXTRA_LIMIT_MS);
        return r.kind === "hung"
            ? {
                kind: "done",
                code: 1,
                stdout: "",
                stderr: `${label} did not return in ${String(EXTRA_LIMIT_MS / 1000)}s`,
            }
            : r;
    };
}
export function makeCall(deps, deadline) {
    return async (label, args) => {
        const result = await deps.gh.run(args, killAtOf(deps.clock, deadline));
        if (result.kind === "hung")
            throw new Hung(label);
        return result;
    };
}
