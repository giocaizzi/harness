// `--run` and `--commit`: poll the Actions runs until they succeed, one fails, or the deadline passes.
import type { Config, Target } from "../core/args.mjs";
import {
  otherSuites,
  parseCommitSha,
  parseRepoView,
  type Repo,
  type RunView,
} from "../core/model.mjs";
import { assess, unfinished, type Part } from "../core/outcome.mjs";
import {
  finalBlock,
  otherAppsNote,
  verdictFailed,
  verdictNoRuns,
  verdictSucceeded,
  verdictTimeout,
  type LogSection,
} from "../core/render.mjs";
import {
  FAIL_FAST_WAIT_MS,
  NO_RUN_MS,
  RATE_LIMIT_WAIT_MS,
  FAST_MS,
  pollDelayMs,
} from "../core/schedule.mjs";
import { Hung } from "./call.mjs";
import { createPoller, type Source } from "./poller.mjs";
import { apiArgs, type Ctx } from "./ports.mjs";
import { Budget, Live, failureSections } from "./report.mjs";

type Attempt<T> = { ok: true; value: T } | { ok: false; error: string };

/** Retries a start-up gh call under the failure budget; undefined (after saying why on stderr) when it gave up. */
async function untilOk<T>(
  ctx: Ctx,
  what: string,
  attempt: () => Promise<Attempt<T>>,
): Promise<T | undefined> {
  const budget = new Budget();
  for (;;) {
    const r = await attempt();
    if (r.ok) return r.value;
    const reaction = budget.fail(r.error);
    if (reaction === "exit") {
      ctx.err(`${ctx.label}: ${what} failed 3 times in a row:`);
      ctx.err(r.error);
      return undefined;
    }
    await ctx.clock.sleep(
      reaction === "backoff" ? RATE_LIMIT_WAIT_MS : FAST_MS,
    );
  }
}

const refPath = (ref: string): string =>
  ref.split("/").map(encodeURIComponent).join("/");

type RunTarget = Extract<Target, { mode: "run" | "commit" }>;

interface Resolved {
  repo: Repo;
  source: Source;
  /** What the verdict lines call the target: `run 123`, `commit abc1234 (main)`. */
  name: string;
}

/** The repo and the run or commit to watch; undefined (after saying why on stderr) when they cannot be found. */
async function resolve(
  ctx: Ctx,
  target: RunTarget,
): Promise<Resolved | undefined> {
  const { call } = ctx;
  const gap = (what: string, stderr: string): Attempt<never> => ({
    ok: false,
    error: stderr.trim() || `${what} gave no usable answer`,
  });
  const repo =
    (target.mode === "run" ? target.repo : undefined) ??
    (await untilOk(ctx, "gh repo view", async () => {
      const r = await call("gh repo view", [
        "repo",
        "view",
        "--json",
        "nameWithOwner",
      ]);
      const slug = r.code === 0 ? parseRepoView(r.stdout) : undefined;
      return slug
        ? { ok: true, value: { host: undefined, slug } }
        : gap("gh repo view", r.stderr);
    }));
  if (!repo) return undefined;
  if (target.mode === "run") {
    return {
      repo,
      source: { kind: "run", id: target.id },
      name: `run ${target.id}`,
    };
  }
  const { ref } = target;
  const sha =
    ref === undefined
      ? await ctx.git.head()
      : await untilOk(ctx, "gh api", async () => {
          const r = await call("gh api", [
            ...apiArgs(repo),
            `repos/${repo.slug}/commits/${refPath(ref)}`,
          ]);
          const found = r.code === 0 ? parseCommitSha(r.stdout) : undefined;
          return found ? { ok: true, value: found } : gap("gh api", r.stderr);
        });
  if (!sha) {
    if (ref === undefined) ctx.err(`${ctx.label}: git rev-parse HEAD failed`);
    return undefined;
  }
  return {
    repo,
    source: { kind: "sha", sha },
    name: `commit ${sha.slice(0, 7)}${ref === undefined ? "" : ` (${ref})`}`,
  };
}

export async function watchRuns(
  ctx: Ctx,
  config: Config,
  target: RunTarget,
): Promise<number> {
  const { call, clock, out, err, label } = ctx;
  const found = await resolve(ctx, target);
  if (!found) return 5;
  const { repo, source, name } = found;

  const poller = createPoller(call, repo, source);
  const live = new Live(ctx);
  const budget = new Budget();
  let views: RunView[] = [];

  /** Commit mode sees Actions runs only: one call at the end says so when other apps report on the commit. */
  async function otherAppsLine(): Promise<void> {
    if (source.kind !== "sha") return;
    try {
      const r = await call("gh api", [
        ...apiArgs(repo),
        `repos/${repo.slug}/commits/${source.sha}/check-suites?per_page=100`,
      ]);
      const others = r.code === 0 ? otherSuites(r.stdout) : 0;
      if (others > 0) out(otherAppsNote(others));
    } catch (e) {
      if (!(e instanceof Hung)) throw e;
    }
  }

  async function finish(
    block: readonly RunView[],
    sections: readonly LogSection[],
    verdict: string,
    code: number,
  ): Promise<number> {
    for (const line of finalBlock(block, sections)) out(line);
    await otherAppsLine();
    out(verdict);
    return code;
  }

  /** Waits 5 s and reads again, so a failure that a retry clears is not reported; then reports with the logs. */
  async function failFast(first: readonly Part[]): Promise<number> {
    await clock.sleep(FAIL_FAST_WAIT_MS);
    const again = await poller.poll();
    let shown = views;
    let failures = first;
    if (again.ok) {
      const overall = assess(again.views);
      if (overall.kind === "failed") {
        shown = again.views;
        failures = overall.failures;
      }
    }
    live.show(shown);
    const sections = await failureSections(ctx, repo, failures, config.tail);
    return finish(shown, sections, verdictFailed(name, failures), 3);
  }

  function timedOut(hung: string | undefined): Promise<number> {
    return finish(
      views,
      [],
      verdictTimeout(name, config.timeout, unfinished(views), hung),
      124,
    );
  }

  let confirmed: string | undefined;
  try {
    for (;;) {
      const res = await poller.poll();
      let wait = pollDelayMs(
        clock.now() - ctx.start,
        config.interval,
        poller.lowQuota,
      );
      if (res.ok) {
        budget.ok();
        views = res.views;
        live.show(views);
        const overall = assess(views);
        if (overall.kind === "failed") return await failFast(overall.failures);
        if (overall.kind === "succeeded") {
          const ids = views.map((v) => v.run.id).join(",");
          if (target.mode === "run" || confirmed === ids) {
            return await finish(
              views,
              [],
              verdictSucceeded(name, views.length),
              0,
            );
          }
          confirmed = ids;
        } else {
          confirmed = undefined;
        }
        if (
          target.mode === "commit" &&
          views.length === 0 &&
          clock.now() - ctx.start >= NO_RUN_MS
        ) {
          return await finish(views, [], verdictNoRuns(name), 1);
        }
      } else {
        const reaction = budget.fail(res.error);
        if (reaction === "exit") {
          err(`${label}: gh api failed 3 times in a row:`);
          err(res.error);
          return 5;
        }
        if (reaction === "backoff") wait = RATE_LIMIT_WAIT_MS;
      }
      const left = ctx.deadline - clock.now();
      if (left <= 0) return await timedOut(undefined);
      await clock.sleep(Math.min(wait, left));
    }
  } catch (e) {
    if (e instanceof Hung) return timedOut(e.call);
    throw e;
  }
}
