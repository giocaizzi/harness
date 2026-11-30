import { logTail, sanitize, transitions, } from "../core/render.mjs";
import { EMPTY_STREAK, onFailure } from "../core/schedule.mjs";
import { apiArgs } from "./ports.mjs";
/** Prints a job's line when it first appears and each time its status or step changes, never a line per poll. */
export class Live {
    ctx;
    seen = new Map();
    constructor(ctx) {
        this.ctx = ctx;
    }
    show(views) {
        const { lines, next } = transitions(this.seen, views, this.ctx.clock.now());
        this.seen = next;
        for (const line of lines)
            this.ctx.out(line);
    }
}
/** The consecutive failures of one kind of gh call. */
export class Budget {
    streak = EMPTY_STREAK;
    ok() {
        this.streak = EMPTY_STREAK;
    }
    fail(stderr) {
        const r = onFailure(this.streak, stderr);
        this.streak = r.streak;
        return r.reaction;
    }
}
/** Fetches each failed job's log, saves it and keeps its tail (a failed run with no job has no log). */
export async function failureSections(ctx, repo, failures, tail) {
    const sections = [];
    const seen = new Set();
    for (const { run, job } of failures) {
        if (!job || seen.has(job.id))
            continue;
        seen.add(job.id);
        const res = await ctx.call("gh api", [
            ...apiArgs(repo),
            `repos/${repo.slug}/actions/jobs/${String(job.id)}/logs`,
        ]);
        const name = sanitize(job.name, 120);
        if (res.code !== 0) {
            sections.push({
                job: name,
                lines: [],
                where: "not saved (log unavailable)",
            });
            continue;
        }
        const saved = await ctx.logs.save(run.id, job.id, res.stdout);
        sections.push({
            job: name,
            lines: logTail(res.stdout, tail),
            where: "path" in saved ? saved.path : `not saved (${saved.why})`,
        });
    }
    return sections;
}
