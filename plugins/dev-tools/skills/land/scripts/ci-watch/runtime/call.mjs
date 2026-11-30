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
/** The own limit of one step-view call: a poll that hangs is skipped, never held. */
export const STEP_LIMIT_MS = 15_000;
/**
 * A call with its own limit, independent of the deadline: a call that hangs comes back as a failed one (never
 * `Hung`), so what is known (an outcome, a round) stays.
 */
export function makeLimited(deps, limitMs) {
    return async (label, args) => {
        const r = await deps.gh.run(args, deps.clock.now() + limitMs);
        return r.kind === "hung"
            ? {
                kind: "done",
                code: 1,
                stdout: "",
                stderr: `${label} did not return in ${String(limitMs / 1000)}s`,
            }
            : r;
    };
}
/** The call for what comes after the outcome is known (the re-read, the logs). */
export const makeExtra = (deps) => makeLimited(deps, EXTRA_LIMIT_MS);
export function makeCall(deps, deadline) {
    return async (label, args) => {
        const result = await deps.gh.run(args, killAtOf(deps.clock, deadline));
        if (result.kind === "hung")
            throw new Hung(label);
        return result;
    };
}
