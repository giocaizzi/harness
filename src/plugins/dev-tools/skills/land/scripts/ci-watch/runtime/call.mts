// Every gh call of a watch: bounded by the deadline, and a call that hangs ends the watch with exit 124.
import type { Call, Deps } from "./ports.mjs";

/** A gh call did not return and was killed 5 s after the deadline (or after its own start, when later). */
export class Hung extends Error {
  constructor(readonly call: string) {
    super(`${call} did not return`);
  }
}

const GRACE_MS = 5000;

export function makeCall(deps: Deps, deadline: number): Call {
  return async (label, args) => {
    const killAt = Math.max(deadline, deps.clock.now()) + GRACE_MS;
    const result = await deps.gh.run(args, killAt);
    if (result.kind === "hung") throw new Hung(label);
    return result;
  };
}
