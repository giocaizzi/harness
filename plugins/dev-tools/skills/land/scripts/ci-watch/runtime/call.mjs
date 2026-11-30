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
export function makeCall(deps, deadline) {
    return async (label, args) => {
        const result = await deps.gh.run(args, killAtOf(deps.clock, deadline));
        if (result.kind === "hung")
            throw new Hung(label);
        return result;
    };
}
