// `gh event listen` on one or more PRs at once: the wait ends on the first listener to return.
import { lastLine } from "../core/model.mjs";
import type { Gh } from "./ports.mjs";

/** The events that wake a PR wait: its state, head, merge conflict and check suites. */
export const PR_EVENTS = [
  "com.github.pull_request.state.changed.v1",
  "com.github.pull_request.head.changed.v1",
  "com.github.pull_request.merge_conflict.v1",
  "com.github.pull_request.check_suite.status.changed.v1",
].join(",");

export type Listened =
  /** An event (exit 0) or the listener's own timeout (exit 8): read again. */
  | { kind: "woke" }
  /** A listener was still running at `killAt` and was killed. */
  | { kind: "hung" }
  /** `gh event listen` is not available: its exit code and its last non-empty stderr line. */
  | { kind: "unavailable"; code: number; why: string | undefined };

/**
 * Starts `gh event listen` on every resource with the same events (a PR's by default) and `--timeout <seconds>`, returns when the first
 * one exits, and stops the others (none outlives the call). A listener still running at `killAt` counts as hung.
 */
export async function listenFirst(
  gh: Gh,
  resources: readonly string[],
  seconds: number,
  killAt: number,
  events: string = PR_EVENTS,
): Promise<Listened> {
  const stop = new AbortController();
  const listeners = resources.map((resource) =>
    gh.run(
      [
        "event",
        "listen",
        "--resource",
        resource,
        "--event",
        events,
        "--timeout",
        String(seconds),
      ],
      killAt,
      stop.signal,
    ),
  );
  const first = await Promise.race(listeners);
  stop.abort();
  await Promise.all(listeners);
  if (first.kind === "hung") return { kind: "hung" };
  if (first.code === 0 || first.code === 8) return { kind: "woke" };
  return { kind: "unavailable", code: first.code, why: lastLine(first.stderr) };
}
