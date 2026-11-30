// One poll of the Actions API: the runs of a commit (or one run) and the jobs of each, as RunViews.
import { parseJobs, parseJson, parseRun, latestRuns, parseRuns, splitResponse, } from "../core/model.mjs";
import { quotaLow } from "../core/schedule.mjs";
import { apiArgs } from "./ports.mjs";
const failure = (r) => ({
    ok: false,
    error: r.stderr.trim() || `gh exited ${String(r.code)}`,
});
export function createPoller(call, repo, source) {
    // A completed run's jobs do not change: read them once, until the run is seen running again (a re-run).
    const cache = new Map();
    let low = false;
    const api = (via, path, headers) => via("gh api", [...apiArgs(repo), ...(headers ? ["-i"] : []), path]);
    async function jobsOf(run, via) {
        const cached = cache.get(run.id);
        if (run.status === "completed" && cached)
            return cached;
        cache.delete(run.id);
        const jobs = [];
        for (let page = 1;; page++) {
            const r = await api(via, `repos/${repo.slug}/actions/runs/${String(run.id)}/jobs?per_page=100&page=${String(page)}`, false);
            const parsed = r.code === 0 ? parseJobs(parseJson(r.stdout)) : undefined;
            if (!parsed) {
                return {
                    ...r,
                    code: r.code || 1,
                    stderr: r.stderr || "unexpected response from gh api",
                };
            }
            jobs.push(...parsed.jobs);
            if (parsed.jobs.length === 0 || jobs.length >= parsed.total)
                break;
        }
        if (run.status === "completed")
            cache.set(run.id, jobs);
        return jobs;
    }
    return {
        get lowQuota() {
            return low;
        },
        async poll(through = call) {
            const path = source.kind === "sha"
                ? `repos/${repo.slug}/actions/runs?head_sha=${source.sha}&per_page=100`
                : `repos/${repo.slug}/actions/runs/${source.id}`;
            const res = await api(through, path, true);
            if (res.code !== 0)
                return failure(res);
            const { remaining, body } = splitResponse(res.stdout);
            if (remaining !== undefined)
                low = quotaLow(remaining);
            const json = parseJson(body);
            const single = source.kind === "run" ? parseRun(json) : undefined;
            const runs = source.kind === "sha" ? parseRuns(json) : single && [single];
            if (!runs)
                return { ok: false, error: "unexpected response from gh api" };
            const views = [];
            for (const run of latestRuns(runs)) {
                const jobs = await jobsOf(run, through);
                if (!Array.isArray(jobs))
                    return failure(jobs);
                views.push({ run, jobs });
            }
            return { ok: true, views };
        },
    };
}
