// The texts land-many prints: the line of a PR that ended, what ended it, and the stderr lines.

/** `PR <n>: <what><suffix>`: the one stdout line of a PR. */
export const resultLine = (pr: string, what: string, suffix: string): string =>
  `PR ${pr}: ${what}${suffix}`;

/** What a disarm attempt adds to a line: whether GitHub took the auto-merge request back. */
export const disarmSuffix = (error: string | undefined): string =>
  error === undefined
    ? " (auto-merge disarmed)"
    : ` (auto-merge still armed: ${error})`;

/** Ends that disarm an armed stack: the PR did not merge or close. */
export const disarms = (what: string): boolean =>
  /^(FAILED|DIRTY|TIMEOUT|ERROR)/.test(what);

/** The stderr line of a stack still armed when the run ends. */
export const exitLine = (top: string, suffix: string): string =>
  `land-many: stack top ${top} on exit${suffix}`;

export const unavailableLine = (why: string, interval: number): string =>
  `land-many: gh event listen unavailable (${why}), polling every ${String(interval)}s`;

export const timeoutWhat = (seconds: number, last: string): string =>
  `TIMEOUT after ${String(seconds)}s, ${last}`;

export const stackedWhat = (base: string): string =>
  `STACKED on ${base}: retarget it (land step 3)`;

export const queueLeftWhat = (times: number): string =>
  `FAILED left the merge queue ${String(times)} times (read its merge_group run)`;

export const topEndedWhat = (top: string, how: string): string =>
  `FAILED its stack's top layer ${top} ended first (${how})`;
