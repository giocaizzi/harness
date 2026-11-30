const SUCCESS = new Set(["success", "neutral", "skipped"]);
const JOB_FAILURE = new Set([
    "failure",
    "timed_out",
    "cancelled",
    "action_required",
]);
const RUN_FAILURE = new Set([...JOB_FAILURE, "startup_failure"]);
export const jobFailed = (job) => job.conclusion !== undefined && JOB_FAILURE.has(job.conclusion);
const runFailed = (run) => run.conclusion !== undefined && RUN_FAILURE.has(run.conclusion);
const runSucceeded = (run) => run.status === "completed" &&
    run.conclusion !== undefined &&
    SUCCESS.has(run.conclusion);
export function assess(views) {
    const failures = [];
    for (const { run, jobs } of views) {
        // A completed run that succeeded wins over its jobs (a `continue-on-error` job reports failure inside it).
        const failed = runSucceeded(run) ? [] : jobs.filter(jobFailed);
        for (const job of failed)
            failures.push({ run, job });
        if (failed.length === 0 && runFailed(run)) {
            failures.push({ run, job: undefined });
        }
    }
    if (failures.length > 0)
        return { kind: "failed", failures };
    if (views.length > 0 && views.every((v) => runSucceeded(v.run))) {
        return { kind: "succeeded" };
    }
    return { kind: "running" };
}
/** Jobs (or runs with no jobs yet) that have not completed. */
export function unfinished(views) {
    const out = [];
    for (const { run, jobs } of views) {
        if (run.status === "completed")
            continue;
        const open = jobs.filter((j) => j.status !== "completed");
        if (open.length === 0)
            out.push({ run, job: undefined });
        for (const job of open)
            out.push({ run, job });
    }
    return out;
}
