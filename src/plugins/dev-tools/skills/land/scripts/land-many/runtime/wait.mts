// The wait between rounds: the first event on any PR still open, or the interval, whichever is first. While a PR's
// required checks are pending, its head's runs are polled and their job lines printed meanwhile.
import { makeLimited, STEP_LIMIT_MS } from "../../forge-watch/runtime/call.mjs";
import { listenFirst } from "../../forge-watch/runtime/listen.mjs";
import {
  during,
  sleepThrough,
  stepViewOf,
  type StepOptions,
  type StepView,
} from "../../forge-watch/runtime/stepview.mjs";
import { unavailableLine } from "../core/lines.mjs";
import type { Land } from "./state.mjs";

/** land-many's step-view gap after the first minute: every pending PR polls on its own, so slower than forge-watch --pr's 15 s. */
const STEP_SLOW_S = 30;

/** A step-view poll holds a round at most 15 s: its calls have their own 15 s limit, and a hung one skips that poll. */
const stepOptions = (land: Land): StepOptions => ({
  slowS: STEP_SLOW_S,
  call: makeLimited(land.ctx, STEP_LIMIT_MS),
});

/** The listener's own limit past its --timeout: the longest a `gh event listen` may run. */
const LISTEN_GRACE_S = 5;

/** The step views of the PRs still open and waiting on pending required checks (job lines prefixed `  PR <n> · `). */
function watching(land: Land): StepView[] {
  const views: StepView[] = [];
  for (const e of land.entries) {
    if (e.done || !e.watch || e.url === undefined) continue;
    const out = (line: string): void => {
      land.ctx.out(`  PR ${e.pr} · ${line}`);
    };
    const view = stepViewOf(land.ctx, e.view, e.url, e.head, out);
    if (view) {
      e.view = view;
      views.push(view);
    }
  }
  return views;
}

/**
 * Waits up to `seconds` for the first event on a PR still open (one `gh event listen` each). A listener still
 * running at `seconds` + 5 s is stopped and counts as unavailable, like any exit but 0 (an event) or 8 (its timeout):
 * events are then off for the run, said once, and the rest of the round is slept.
 */
export async function waitRound(land: Land, seconds: number): Promise<void> {
  const { clock, err } = land.ctx;
  const t0 = clock.now();
  const views = watching(land);
  const urls = land.entries.flatMap((e) =>
    !e.done && e.url !== undefined ? [e.url] : [],
  );
  // A PR never read yet has no url to listen on; with none to listen on, this round just sleeps.
  if (land.events && urls.length > 0) {
    const killAt = t0 + (seconds + LISTEN_GRACE_S) * 1000;
    const r = await during(
      land.ctx,
      listenFirst(land.ctx.gh, urls, seconds, killAt),
      views,
      stepOptions(land),
    );
    if (r.kind === "woke") return;
    land.events = false;
    const why =
      r.kind === "hung"
        ? "still running 5s after its timeout"
        : (r.why ?? `exit ${String(r.code)}`);
    err(unavailableLine(why, land.config.interval));
  }
  const rest = seconds * 1000 - (clock.now() - t0);
  if (rest > 0) await sleepThrough(land.ctx, rest, views, stepOptions(land));
}
