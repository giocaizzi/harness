// The step view of a PR's head: its Actions runs and jobs, polled on a schedule while the PR waits on its checks.
import { repoFromPrUrl, type Repo, type RunView } from "../core/model.mjs";
import { pollDelayMs } from "../core/schedule.mjs";
import { createPoller, type Poller } from "./poller.mjs";
import type { Call, Ctx } from "./ports.mjs";
import { Live } from "./report.mjs";

/** The poll gap after the first minute, in seconds. */
export const STEP_SLOW_S = 15;

/** The runs of one head commit: a poller and the job lines it has printed. */
export class StepView {
  readonly poller: Poller;
  readonly live: Live;
  polled = false;
  last: RunView[] | undefined;

  constructor(
    ctx: Ctx,
    readonly head: string,
    readonly repo: Repo,
    out: (line: string) => void = ctx.out,
  ) {
    this.poller = createPoller(ctx.call, repo, { kind: "sha", sha: head });
    this.live = new Live({ ...ctx, out });
  }

  /** One poll (through `through`, ctx.call by default): its gh errors never count and never print, they skip the poll. */
  async poll(through?: Call): Promise<void> {
    const r = await this.poller.poll(through);
    this.polled = true;
    if (r.ok) {
      this.last = r.views;
      this.live.show(r.views);
    }
  }
}

/** The step view of `head`: `current` when it is for that head, else a new one; none without a repo or a head. */
export function stepViewOf(
  ctx: Ctx,
  current: StepView | undefined,
  url: string,
  head: string,
  out?: (line: string) => void,
): StepView | undefined {
  const repo = repoFromPrUrl(url);
  if (!repo || head === "") return undefined;
  return current?.head === head ? current : new StepView(ctx, head, repo, out);
}

/** How a watch follows its step views: the gap after the first minute, and the call a poll goes through. */
export interface StepOptions {
  slowS: number;
  /** Replaces the deadline-bound call: a limited one lets a hung poll skip, never hold the wait. */
  call?: Call;
}

const DEFAULT_STEP: StepOptions = { slowS: STEP_SLOW_S };

/** Awaits `waiting`; with step views, polls each head's runs on the step schedule meanwhile. */
export async function during<T>(
  ctx: Ctx,
  waiting: Promise<T>,
  views: readonly StepView[],
  step: StepOptions = DEFAULT_STEP,
): Promise<T> {
  if (views.length === 0) return waiting;
  const state = { over: false };
  const end = (): void => {
    state.over = true;
  };
  const isOver = (): boolean => state.over;
  void waiting.then(end, end);
  const stop = new AbortController();
  const follow = async (s: StepView): Promise<void> => {
    while (!isOver()) {
      if (s.polled) {
        const delay = pollDelayMs(
          ctx.clock.now() - ctx.start,
          step.slowS,
          s.poller.lowQuota,
        );
        await Promise.race([
          waiting.catch(end),
          ctx.clock.sleep(delay, stop.signal),
        ]);
        if (isOver()) break;
      }
      await s.poll(step.call);
    }
  };
  try {
    await Promise.all(views.map(follow));
  } finally {
    stop.abort();
  }
  return waiting;
}

/** Sleeps `ms`, polling the step views meanwhile. */
export async function sleepThrough(
  ctx: Ctx,
  ms: number,
  views: readonly StepView[],
  step: StepOptions = DEFAULT_STEP,
): Promise<void> {
  const stop = new AbortController();
  try {
    await during(ctx, ctx.clock.sleep(ms, stop.signal), views, step);
  } finally {
    stop.abort();
  }
}
