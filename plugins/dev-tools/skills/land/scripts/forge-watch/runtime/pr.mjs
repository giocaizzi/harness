import { parseChecks, parsePrView } from "../core/model.mjs";
import { assess } from "../core/outcome.mjs";
import { finalBlock, prTimeout, sanitize } from "../core/render.mjs";
import { FAIL_FAST_WAIT_MS } from "../core/schedule.mjs";
import { Hung, killAtOf } from "./call.mjs";
import { listenFirst } from "./listen.mjs";
import { failureSections } from "./report.mjs";
import { during, sleepThrough, stepViewOf, } from "./stepview.mjs";
export async function watchPr(ctx, config, pr) {
    const { call, clock, out, err, label } = ctx;
    let fails = 0;
    let state = "";
    let merge = "";
    let pending = "";
    let url = "";
    let head = "";
    let events = true;
    let step;
    /** The step view of the current head, when the view gave a head and a repo. */
    function stepViewFor() {
        const s = stepViewOf(ctx, step, url, head);
        if (s)
            step = s;
        return s;
    }
    /** The head's runs as the failure left them: the log tails of what failed, before the PR's own lines. */
    async function showFailure(s) {
        await clock.sleep(FAIL_FAST_WAIT_MS);
        await s.poll(ctx.extra);
        if (!s.last)
            return;
        const overall = assess(s.last);
        const sections = overall.kind === "failed"
            ? await failureSections(ctx, s.repo, overall.failures, config.tail)
            : [];
        for (const line of finalBlock(s.last, sections))
            out(line);
    }
    const timedOut = (hung) => {
        out(prTimeout({ pr, seconds: config.timeout, state, merge, pending, hung }));
        return 124;
    };
    const secondsLeft = () => Math.ceil((ctx.deadline - clock.now()) / 1000);
    try {
        for (;;) {
            const v = await call("gh pr view", [
                "pr",
                "view",
                pr,
                "--json",
                "state,mergeStateStatus,url,headRefOid",
            ]);
            const view = v.code === 0 ? parsePrView(v.stdout) : undefined;
            if (view) {
                fails = 0;
                ({ state, mergeStateStatus: merge, url, headRefOid: head } = view);
                if (state === "MERGED") {
                    out(`PR ${pr} merged`);
                    return 0;
                }
                if (state === "CLOSED") {
                    out(`PR ${pr} closed without merging`);
                    return 1;
                }
                // Exits non-zero while checks are pending or failed, and prints nothing when the PR has none: read the output only.
                const c = await call("gh pr checks", [
                    "pr",
                    "checks",
                    pr,
                    "--required",
                    "--json",
                    "name,bucket,link",
                ]);
                const checks = parseChecks(c.stdout);
                const failed = checks.filter((k) => k.bucket === "fail" || k.bucket === "cancel");
                if (failed.length > 0) {
                    const s = stepViewFor();
                    if (s)
                        await showFailure(s);
                    out(`PR ${pr}: required check failed`);
                    for (const k of failed)
                        out(`  ${sanitize(k.name, 120)} ${sanitize(k.link, 500)}`);
                    return 3;
                }
                pending = checks
                    .filter((k) => k.bucket === "pending")
                    .map((k) => sanitize(k.name, 120))
                    .join(",");
                if (merge === "BEHIND") {
                    out(`PR ${pr} is behind its base: update the branch`);
                    return 4;
                }
                if (merge === "DIRTY") {
                    out(`PR ${pr} has a merge conflict: resolve it`);
                    return 4;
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
            const watching = pending === "" ? undefined : stepViewFor();
            if (events && url !== "") {
                // An event (0) or its timeout (8) just means: read again. Its stdout is not needed.
                const seconds = Math.min(config.interval, left);
                const r = await during(ctx, listenFirst(ctx.gh, [url], seconds, killAtOf(clock, ctx.deadline)), watching ? [watching] : []);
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
            await sleepThrough(ctx, Math.min(config.interval, left) * 1000, watching ? [watching] : []);
        }
    }
    catch (e) {
        if (e instanceof Hung)
            return timedOut(e.call);
        throw e;
    }
}
