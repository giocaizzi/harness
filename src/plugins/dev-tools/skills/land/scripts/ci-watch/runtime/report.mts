// Shared by the PR and run watches: the live job lines, the failure budget and the failed jobs' logs.
import type { Repo, RunView } from "../core/model.mjs";
import type { Part } from "../core/outcome.mjs";
import {
  logTail,
  sanitize,
  transitions,
  type LogSection,
} from "../core/render.mjs";
import { EMPTY_STREAK, onFailure, type Reaction } from "../core/schedule.mjs";
import { apiArgs, type Ctx } from "./ports.mjs";

/** Prints a job's line when it first appears and each time its status or step changes, never a line per poll. */
export class Live {
  private seen: ReadonlyMap<string, string> = new Map();

  constructor(private readonly ctx: Ctx) {}

  show(views: readonly RunView[]): void {
    const { lines, next } = transitions(this.seen, views, this.ctx.clock.now());
    this.seen = next;
    for (const line of lines) this.ctx.out(line);
  }
}

/** The consecutive failures of one kind of gh call. */
export class Budget {
  private streak = EMPTY_STREAK;

  ok(): void {
    this.streak = EMPTY_STREAK;
  }

  fail(stderr: string): Reaction {
    const r = onFailure(this.streak, stderr);
    this.streak = r.streak;
    return r.reaction;
  }
}

/** Fetches each failed job's log, saves it and keeps its tail (a failed run with no job has no log). */
export async function failureSections(
  ctx: Ctx,
  repo: Repo,
  failures: readonly Part[],
  tail: number,
): Promise<LogSection[]> {
  const sections: LogSection[] = [];
  const seen = new Set<number>();
  for (const { run, job } of failures) {
    if (!job || seen.has(job.id)) continue;
    seen.add(job.id);
    const path = `repos/${repo.slug}/actions/jobs/${String(job.id)}/logs`;
    // A log holds ANSI colours, which recent gh refuses to print without this flag (sanitize strips them); an
    // older gh that does not know the flag gets the call again without it.
    let res = await ctx.extra("gh api", [
      ...apiArgs(repo),
      "--allow-escape-sequences",
      path,
    ]);
    if (res.code !== 0 && res.stderr.includes("unknown flag"))
      res = await ctx.extra("gh api", [...apiArgs(repo), path]);
    const name = sanitize(job.name, 120);
    if (res.code !== 0) {
      const why = sanitize(res.stderr.trim().split("\n").pop() ?? "", 200);
      sections.push({
        job: name,
        lines: [],
        where: `not saved (log unavailable${why ? `: ${why}` : ""})`,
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
