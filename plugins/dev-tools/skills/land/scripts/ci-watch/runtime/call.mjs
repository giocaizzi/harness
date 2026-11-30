/** A gh call did not return and was killed 5 s after the deadline (or after its own start, when later). */
export class Hung extends Error {
    call;
    constructor(call) {
        super(`${call} did not return`);
        this.call = call;
    }
}
const GRACE_MS = 5000;
export function makeCall(deps, deadline) {
    return async (label, args) => {
        const killAt = Math.max(deadline, deps.clock.now()) + GRACE_MS;
        const result = await deps.gh.run(args, killAt);
        if (result.kind === "hung")
            throw new Hung(label);
        return result;
    };
}
