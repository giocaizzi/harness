// What a set of runs means: still going, succeeded, or failed (and which jobs).
import type { Job, Run, RunView } from "./model.mjs";

const SUCCESS = new Set(["success", "neutral", "skipped"]);
const JOB_FAILURE = new Set([
  "failure",
  "timed_out",
  "cancelled",
  "action_required",
]);
const RUN_FAILURE = new Set([...JOB_FAILURE, "startup_failure"]);

/** A job of a run, or the run itself when it has no job to name (a startup failure, a run not started). */
export interface Part {
  run: Run;
  job: Job | undefined;
}

export type Overall =
  | { kind: "failed"; failures: Part[] }
  | { kind: "succeeded" }
  | { kind: "running" };

export const jobFailed = (job: Job): boolean =>
  job.conclusion !== undefined && JOB_FAILURE.has(job.conclusion);

const runFailed = (run: Run): boolean =>
  run.conclusion !== undefined && RUN_FAILURE.has(run.conclusion);

const runSucceeded = (run: Run): boolean =>
  run.status === "completed" &&
  run.conclusion !== undefined &&
  SUCCESS.has(run.conclusion);

export function assess(views: readonly RunView[]): Overall {
  const failures: Part[] = [];
  for (const { run, jobs } of views) {
    // A completed run that succeeded wins over its jobs (a `continue-on-error` job reports failure inside it).
    const failed = runSucceeded(run) ? [] : jobs.filter(jobFailed);
    for (const job of failed) failures.push({ run, job });
    if (failed.length === 0 && runFailed(run)) {
      failures.push({ run, job: undefined });
    }
  }
  if (failures.length > 0) return { kind: "failed", failures };
  if (views.length > 0 && views.every((v) => runSucceeded(v.run))) {
    return { kind: "succeeded" };
  }
  return { kind: "running" };
}

/** Jobs (or runs with no jobs yet) that have not completed. */
export function unfinished(views: readonly RunView[]): Part[] {
  const out: Part[] = [];
  for (const { run, jobs } of views) {
    if (run.status === "completed") continue;
    const open = jobs.filter((j) => j.status !== "completed");
    if (open.length === 0) out.push({ run, job: undefined });
    for (const job of open) out.push({ run, job });
  }
  return out;
}
