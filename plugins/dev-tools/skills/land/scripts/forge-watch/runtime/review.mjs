import { reviewTimeout } from "../core/render.mjs";
import { newReview, parsePrReviews, reviewExit, reviewLines, } from "../core/review.mjs";
import { Hung, killAtOf } from "./call.mjs";
import { listenFirst } from "./listen.mjs";
/** The events that wake a review wait: a submitted review, or the PR merged or closed. */
export const REVIEW_EVENTS = [
    "com.github.pull_request.review.submitted.v1",
    "com.github.pull_request.state.changed.v1",
].join(",");
export async function watchReview(ctx, config, pr) {
    const { call, clock, out, err, label } = ctx;
    let fails = 0;
    let events = true;
    let baseline;
    const secondsLeft = () => Math.ceil((ctx.deadline - clock.now()) / 1000);
    const timedOut = (hung) => {
        out(reviewTimeout({ pr, seconds: config.timeout, hung }));
        return 124;
    };
    try {
        for (;;) {
            const v = await call("gh pr view", [
                "pr",
                "view",
                pr,
                "--json",
                "state,url,reviews",
            ]);
            const view = v.code === 0 ? parsePrReviews(v.stdout) : undefined;
            let url = "";
            if (view) {
                fails = 0;
                url = view.url;
                if (view.state === "MERGED" || view.state === "CLOSED") {
                    out(view.state === "MERGED"
                        ? `PR ${pr} merged: no review to wait for`
                        : `PR ${pr} closed without merging: no review to wait for`);
                    return 1;
                }
                if (baseline === undefined) {
                    // A pending review is a draft that may be submitted during the watch: it is not part of the baseline.
                    baseline = new Set(view.reviews.filter((r) => r.state !== "PENDING").map((r) => r.id));
                }
                else {
                    const found = newReview(view.reviews, baseline);
                    if (found) {
                        for (const line of reviewLines(pr, found))
                            out(line);
                        return reviewExit(found);
                    }
                }
            }
            else {
                fails++;
                if (fails >= 3) {
                    err(`${label}: gh pr view ${pr} failed ${String(fails)} times in a row:`);
                    const why = v.stderr.trimEnd() || (v.code === 0 ? "unexpected gh output" : "");
                    if (why !== "")
                        err(why);
                    return 5;
                }
            }
            let left = secondsLeft();
            if (left <= 0)
                return timedOut(undefined);
            if (events && url !== "") {
                const r = await listenFirst(ctx.gh, [url], Math.min(config.interval, left), killAtOf(clock, ctx.deadline), REVIEW_EVENTS);
                if (r.kind === "hung")
                    throw new Hung("gh event listen");
                if (r.kind === "woke")
                    continue;
                events = false;
                err(`${label}: gh event listen unavailable (${r.why ?? `exit ${String(r.code)}`}), polling every ${String(config.interval)}s`);
                left = secondsLeft();
                if (left <= 0)
                    return timedOut(undefined);
            }
            await clock.sleep(Math.min(config.interval, left) * 1000);
        }
    }
    catch (e) {
        if (e instanceof Hung)
            return timedOut(e.call);
        throw e;
    }
}
