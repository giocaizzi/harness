// One watch from start to exit code, over injected gh, clock, git and output.
import type { Config } from "../core/args.mjs";
import { makeCall, makeExtra } from "./call.mjs";
import type { Ctx, Deps } from "./ports.mjs";
import { watchPr } from "./pr.mjs";
import { watchReview } from "./review.mjs";
import { watchRuns } from "./runs.mjs";

/** Runs the watch the config asks for and returns its exit code; no gh call outlives it. */
export async function watch(deps: Deps, config: Config): Promise<number> {
  const start = deps.clock.now();
  const deadline = start + config.timeout * 1000;
  const ctx: Ctx = {
    ...deps,
    call: makeCall(deps, deadline),
    extra: makeExtra(deps),
    start,
    deadline,
  };
  try {
    const { target } = config;
    if (target.mode === "pr") return await watchPr(ctx, config, target.pr);
    if (target.mode === "review") {
      return await watchReview(ctx, config, target.pr);
    }
    return await watchRuns(ctx, config, target);
  } finally {
    await deps.gh.stopAll();
  }
}
