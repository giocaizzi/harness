// `gh event listen` on one or more PRs at once: the wait ends on the first listener to return.
import { lastLine } from "../core/model.mjs";
/** The events that wake a PR wait: its state, head, merge conflict and check suites. */
export const PR_EVENTS = [
    "com.github.pull_request.state.changed.v1",
    "com.github.pull_request.head.changed.v1",
    "com.github.pull_request.merge_conflict.v1",
    "com.github.pull_request.check_suite.status.changed.v1",
].join(",");
/**
 * Starts `gh event listen` on every resource with the same events (a PR's by default) and `--timeout <seconds>`, returns when the first
 * one exits, and stops the others (none outlives the call). A listener still running at `killAt` counts as hung.
 */
export async function listenFirst(gh, resources, seconds, killAt, events = PR_EVENTS) {
    const stop = new AbortController();
    const listeners = resources.map((resource) => gh.run([
        "event",
        "listen",
        "--resource",
        resource,
        "--event",
        events,
        "--timeout",
        String(seconds),
    ], killAt, stop.signal));
    const first = await Promise.race(listeners);
    stop.abort();
    await Promise.all(listeners);
    if (first.kind === "hung")
        return { kind: "hung" };
    if (first.code === 0 || first.code === 8)
        return { kind: "woke" };
    return { kind: "unavailable", code: first.code, why: lastLine(first.stderr) };
}
