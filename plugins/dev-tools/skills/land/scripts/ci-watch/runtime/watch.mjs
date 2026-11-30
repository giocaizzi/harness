import { makeCall, makeExtra } from "./call.mjs";
import { watchPr } from "./pr.mjs";
import { watchRuns } from "./runs.mjs";
/** Runs the watch the config asks for and returns its exit code; no gh call outlives it. */
export async function watch(deps, config) {
    const start = deps.clock.now();
    const deadline = start + config.timeout * 1000;
    const ctx = {
        ...deps,
        call: makeCall(deps, deadline),
        extra: makeExtra(deps),
        start,
        deadline,
    };
    try {
        const { target } = config;
        return target.mode === "pr"
            ? await watchPr(ctx, config, target.pr)
            : await watchRuns(ctx, config, target);
    }
    finally {
        await deps.gh.stopAll();
    }
}
