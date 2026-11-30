// Every gh call of a watch: bounded by the deadline, and a call that hangs ends the watch with exit 124.
import type { Call, Clock, Deps } from "./ports.mjs";

/** A gh call did not return and was killed 5 s after the deadline (or after its own start, when later). */
export class Hung extends Error {
  constructor(readonly call: string) {
    super(`${call} did not return`);
  }
}

const GRACE_MS = 5000;

/** When a call is killed: 5 s past the deadline, or past its own start when that is later. */
export const killAtOf = (clock: Clock, deadline: number): number =>
  Math.max(deadline, clock.now()) + GRACE_MS;

export function makeCall(deps: Deps, deadline: number): Call {
  return async (label, args) => {
    const result = await deps.gh.run(args, killAtOf(deps.clock, deadline));
    if (result.kind === "hung") throw new Hung(label);
    return result;
  };
}
