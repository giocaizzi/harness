// When forge-watch polls again, and what it does with a failed gh call.

export const FAST_MS = 3000;
export const FAST_PHASE_MS = 60_000;
export const LOW_QUOTA_MS = 60_000;
export const RATE_LIMIT_WAIT_MS = 15_000;
export const FAIL_FAST_WAIT_MS = 5000;
/** Commit mode gives a pushed commit this long to show a workflow run. */
export const NO_RUN_MS = 90_000;

const LOW_QUOTA = 500;
const MAX_FAILS = 3;
const MAX_RATE_LIMITED = 5;

/** The gap before the next poll: 3 s for the first minute, then `slowS` (stretched to 60 s while the quota is low). */
export function pollDelayMs(
  elapsedMs: number,
  slowS: number,
  lowQuota: boolean,
): number {
  if (elapsedMs < FAST_PHASE_MS) return FAST_MS;
  return Math.max(slowS * 1000, lowQuota ? LOW_QUOTA_MS : 0);
}

export const isRateLimit = (stderr: string): boolean =>
  /rate limit|HTTP 429|abuse detection/i.test(stderr);

export const quotaLow = (remaining: number | undefined): boolean =>
  remaining !== undefined && remaining < LOW_QUOTA;

export interface Streak {
  fails: number;
  limited: number;
}

export type Reaction = "backoff" | "retry" | "exit";

export const EMPTY_STREAK: Streak = { fails: 0, limited: 0 };

/**
 * A failed call: rate-limit errors back off without counting, up to 5 in a row (the 6th counts);
 * every other error counts, and the third in a row ends the watch.
 */
export function onFailure(
  streak: Streak,
  stderr: string,
): { streak: Streak; reaction: Reaction } {
  const limited = isRateLimit(stderr);
  if (limited && streak.limited < MAX_RATE_LIMITED) {
    return {
      streak: { ...streak, limited: streak.limited + 1 },
      reaction: "backoff",
    };
  }
  const fails = streak.fails + 1;
  return {
    streak: { fails, limited: limited ? streak.limited : 0 },
    reaction: fails >= MAX_FAILS ? "exit" : "retry",
  };
}
