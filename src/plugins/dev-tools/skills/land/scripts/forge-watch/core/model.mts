// The shapes forge-watch works on, and the readers that turn `gh` output (unknown until read here) into them.
// Pure: no I/O. A reader returns undefined for a shape it does not recognise.

/** A repository, and its host when that is not github.com. */
export interface Repo {
  host: string | undefined;
  slug: string;
}

export interface Step {
  number: number;
  name: string;
  status: string;
  conclusion: string | undefined;
}

export interface Job {
  id: number;
  name: string;
  status: string;
  conclusion: string | undefined;
  startedAt: number | undefined;
  completedAt: number | undefined;
  steps: Step[];
}

export interface Run {
  id: number;
  name: string;
  status: string;
  conclusion: string | undefined;
  htmlUrl: string;
  /** What makes two runs the same check: the workflow and the event that started it. */
  workflowId?: number;
  event?: string;
  createdAt?: string;
}

export interface RunView {
  run: Run;
  jobs: Job[];
}

export interface PrView {
  state: string;
  mergeStateStatus: string;
  url: string;
  headRefOid: string;
}

export interface Check {
  name: string;
  bucket: string;
  link: string;
}

export const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

export const text = (v: unknown): string => (typeof v === "string" ? v : "");

const optional = (v: unknown): string | undefined =>
  typeof v === "string" && v !== "" ? v : undefined;

export const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

/** Milliseconds since the epoch; Go's zero time (0001-01-01) and anything unparsable is undefined. */
function time(v: unknown): number | undefined {
  if (typeof v !== "string" || v.startsWith("0001-")) return undefined;
  const t = Date.parse(v);
  return Number.isNaN(t) ? undefined : t;
}

/** The first line of a text (`head -n 1`), empty for an empty text. */
export const firstLine = (s: string): string => s.split(/\r?\n/, 1)[0] ?? "";

/** The last non-empty line of a text, or undefined when there is none. */
export const lastLine = (s: string): string | undefined =>
  s
    .split(/\r?\n/)
    .filter((l) => l !== "")
    .at(-1);

export function parseJson(raw: string): unknown {
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return undefined;
  }
}

function parseStep(v: unknown): Step | undefined {
  if (!isRecord(v) || typeof v.number !== "number") return undefined;
  return {
    number: v.number,
    name: text(v.name),
    status: text(v.status),
    conclusion: optional(v.conclusion),
  };
}

function parseJob(v: unknown): Job | undefined {
  if (!isRecord(v) || typeof v.id !== "number") return undefined;
  const steps: Step[] = [];
  for (const s of list(v.steps)) {
    const step = parseStep(s);
    if (step) steps.push(step);
  }
  return {
    id: v.id,
    name: text(v.name),
    status: text(v.status),
    conclusion: optional(v.conclusion),
    startedAt: time(v.started_at),
    completedAt: time(v.completed_at),
    steps: steps.sort((a, b) => a.number - b.number),
  };
}

export function parseRun(v: unknown): Run | undefined {
  if (!isRecord(v) || typeof v.id !== "number") return undefined;
  return {
    id: v.id,
    name: text(v.name) || text(v.display_title) || "workflow",
    status: text(v.status),
    conclusion: optional(v.conclusion),
    htmlUrl: text(v.html_url),
    ...(typeof v.workflow_id === "number" && { workflowId: v.workflow_id }),
    ...(typeof v.event === "string" && { event: v.event }),
    ...(typeof v.created_at === "string" && { createdAt: v.created_at }),
  };
}

const newer = (a: Run, b: Run): boolean => {
  const ta = Date.parse(a.createdAt ?? "");
  const tb = Date.parse(b.createdAt ?? "");
  if (!Number.isNaN(ta) && !Number.isNaN(tb) && ta !== tb) return ta > tb;
  return a.id > b.id;
};

/** Only the newest run of each (workflow, event), as GitHub's checks show it: older runs are superseded. A run without a workflow id stays. */
export function latestRuns(runs: readonly Run[]): Run[] {
  const best = new Map<string, Run>();
  const kept: Run[] = [];
  for (const run of runs) {
    if (run.workflowId === undefined) {
      kept.push(run);
      continue;
    }
    const key = `${String(run.workflowId)}\0${run.event ?? ""}`;
    const cur = best.get(key);
    if (!cur || newer(run, cur)) best.set(key, run);
  }
  return [...kept, ...best.values()].sort((a, b) => a.id - b.id);
}

/** `GET actions/runs?head_sha=...`: the runs, oldest first. */
export function parseRuns(body: unknown): Run[] | undefined {
  if (!isRecord(body) || !Array.isArray(body.workflow_runs)) {
    return undefined;
  }
  const runs: Run[] = [];
  for (const r of list(body.workflow_runs)) {
    const run = parseRun(r);
    if (run) runs.push(run);
  }
  return runs.sort((a, b) => a.id - b.id);
}

/** `GET actions/runs/<id>/jobs`: one page of jobs and the total across pages. */
export function parseJobs(
  body: unknown,
): { total: number; jobs: Job[] } | undefined {
  if (!isRecord(body) || !Array.isArray(body.jobs)) return undefined;
  const jobs: Job[] = [];
  for (const j of list(body.jobs)) {
    const job = parseJob(j);
    if (job) jobs.push(job);
  }
  const total = body.total_count;
  return { total: typeof total === "number" ? total : jobs.length, jobs };
}

/** `gh api -i` output: the rate-limit headroom the headers report, and the body after them. */
export function splitResponse(raw: string): {
  remaining: number | undefined;
  body: string;
} {
  const gap = /\r?\n\r?\n/.exec(raw);
  const head = gap ? raw.slice(0, gap.index) : "";
  const body = gap ? raw.slice(gap.index + gap[0].length) : raw;
  const header = /^x-ratelimit-remaining:\s*(\d+)\s*$/im.exec(head);
  return { remaining: header?.[1] ? Number(header[1]) : undefined, body };
}

export function parsePrView(raw: string): PrView | undefined {
  const v = parseJson(raw);
  if (
    !isRecord(v) ||
    typeof v.state !== "string" ||
    typeof v.mergeStateStatus !== "string"
  ) {
    return undefined;
  }
  return {
    state: v.state,
    mergeStateStatus: v.mergeStateStatus,
    url: text(v.url),
    headRefOid: text(v.headRefOid),
  };
}

/** `gh pr checks --json`: whatever the exit code, an unparsable or empty output is no checks. */
export function parseChecks(raw: string): Check[] {
  const checks: Check[] = [];
  for (const c of list(parseJson(raw))) {
    if (isRecord(c)) {
      checks.push({
        name: text(c.name),
        bucket: text(c.bucket),
        link: text(c.link),
      });
    }
  }
  return checks;
}

/** `gh repo view --json nameWithOwner,url`: the slug, and the host when it is not github.com. */
export function parseRepoView(raw: string): Repo | undefined {
  const v = parseJson(raw);
  const slug = isRecord(v) ? optional(v.nameWithOwner) : undefined;
  if (!isRecord(v) || !slug) return undefined;
  const host = /^https?:\/\/([^/\s]+)\//.exec(optional(v.url) ?? "")?.[1];
  return { host: host === "github.com" ? undefined : host, slug };
}

/** `GET commits/<ref>`: the full sha. */
export function parseCommitSha(raw: string): string | undefined {
  const v = parseJson(raw);
  return isRecord(v) ? optional(v.sha) : undefined;
}

/** The number of check suites a commit has from apps other than GitHub Actions. */
export function otherSuites(raw: string): number {
  const v = parseJson(raw);
  if (!isRecord(v)) return 0;
  return list(v.check_suites).filter((s) => {
    const app = isRecord(s) ? s.app : undefined;
    return isRecord(app) && app.slug !== "github-actions";
  }).length;
}

const hostRepo = (host: string, owner: string, name: string): Repo => ({
  host: host === "github.com" ? undefined : host,
  slug: `${owner}/${name}`,
});

/** `https://<host>/<owner>/<repo>/pull/<n>`. */
export function repoFromPrUrl(url: string): Repo | undefined {
  const m = /^https?:\/\/([^/\s]+)\/([^/\s]+)\/([^/\s]+)\/pull\/\d+/.exec(url);
  return m?.[1] && m[2] && m[3] ? hostRepo(m[1], m[2], m[3]) : undefined;
}

/** A run URL, containing `/actions/runs/<id>`: its repo and run id. */
export function parseRunUrl(
  url: string,
): { repo: Repo; id: string } | undefined {
  const m =
    /^https?:\/\/([^/\s]+)\/([^/\s]+)\/([^/\s]+)\/actions\/runs\/([1-9][0-9]*)(?:[/?#]|$)/.exec(
      url,
    );
  return m?.[1] && m[2] && m[3] && m[4]
    ? { repo: hostRepo(m[1], m[2], m[3]), id: m[4] }
    : undefined;
}
