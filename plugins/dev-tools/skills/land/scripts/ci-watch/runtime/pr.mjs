import { parseChecks, parsePrView, repoFromPrUrl, } from "../core/model.mjs";
import { assess } from "../core/outcome.mjs";
import { finalBlock, prTimeout, sanitize } from "../core/render.mjs";
import { FAIL_FAST_WAIT_MS, pollDelayMs } from "../core/schedule.mjs";
import { Hung } from "./call.mjs";
import { createPoller } from "./poller.mjs";
import { Live, failureSections } from "./report.mjs";
const EVENTS = [
    "com.github.pull_request.state.changed.v1",
    "com.github.pull_request.head.changed.v1",
    "com.github.pull_request.merge_conflict.v1",
    "com.github.pull_request.check_suite.status.changed.v1",
].join(",");
const STEP_SLOW_S = 15;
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
        const repo = repoFromPrUrl(url);
        if (!repo || head === "")
            return undefined;
        if (step?.head !== head) {
            step = {
                head,
                repo,
                poller: createPoller(call, repo, { kind: "sha", sha: head }),
                live: new Live(ctx),
                polled: false,
                last: undefined,
            };
        }
        return step;
    }
    /** One step-view poll: its gh errors never count and never print, they skip the poll. */
    async function pollStep(s, through) {
        const r = await s.poller.poll(through);
        s.polled = true;
        if (r.ok) {
            s.last = r.views;
            s.live.show(r.views);
        }
    }
    /** Awaits `waiting`; with a step view, polls the head's runs on the step schedule meanwhile. */
    async function during(waiting, s) {
        if (!s)
            return waiting;
        const state = { over: false };
        const end = () => {
            state.over = true;
        };
        const isOver = () => state.over;
        void waiting.then(end, end);
        const stop = new AbortController();
        try {
            while (!isOver()) {
                if (s.polled) {
                    const delay = pollDelayMs(clock.now() - ctx.start, STEP_SLOW_S, s.poller.lowQuota);
                    await Promise.race([
                        waiting.catch(end),
                        clock.sleep(delay, stop.signal),
                    ]);
                    if (isOver())
                        break;
                }
                await pollStep(s);
            }
        }
        finally {
            stop.abort();
        }
        return waiting;
    }
    async function sleepThrough(ms, s) {
        const stop = new AbortController();
        try {
            await during(clock.sleep(ms, stop.signal), s);
        }
        finally {
            stop.abort();
        }
    }
    /** The head's runs as the failure left them: the log tails of what failed, before wait-pr's lines. */
    async function showFailure(s) {
        await clock.sleep(FAIL_FAST_WAIT_MS);
        await pollStep(s, ctx.extra);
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
                const r = await during(call("gh event listen", [
                    "event",
                    "listen",
                    "--resource",
                    url,
                    "--timeout",
                    String(Math.min(config.interval, left)),
                    "--event",
                    EVENTS,
                ]), watching);
                if (r.code === 0 || r.code === 8)
                    continue;
                events = false;
                const why = r.stderr
                    .split(/\r?\n/)
                    .filter((l) => l !== "")
                    .at(-1);
                err(`${label}: gh event listen unavailable (${why ?? `exit ${String(r.code)}`}), polling every ${String(config.interval)}s`);
                left = secondsLeft();
                if (left <= 0)
                    return timedOut(undefined);
            }
            await sleepThrough(Math.min(config.interval, left) * 1000, watching);
        }
    }
    catch (e) {
        if (e instanceof Hung)
            return timedOut(e.call);
        throw e;
    }
}
