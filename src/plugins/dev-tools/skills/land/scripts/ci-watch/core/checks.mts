// A PR's checks as GitHub's GraphQL reports them (the head's rollup and check suites), flattened to one bucket per
// check, and the verdict over them and the required check names. Pure: no I/O.
import { isRecord, list, text, type Check } from "./model.mjs";
import { sanitize } from "./render.mjs";

/** One PR read: its state, merge state, head, queue facts and the head's checks. */
export interface PrRead {
  id: string;
  url: string;
  state: string;
  merge: string;
  head: string;
  base: string;
  /** An auto-merge request is enabled on it. */
  armed: boolean;
  /** It sits in the merge queue now. */
  queued: boolean;
  /** Its base branch has a merge queue. */
  queue: boolean;
  /** The merge commit, once merged. */
  sha: string;
  /** The workflows with a run still running on the head (WAITING counts), sorted. */
  running: string[];
  checks: Check[];
}

// Names are joined by U+001F so one holding "/" cannot collide with another.
const SEP = "\u001f";

const at = (v: unknown, ...path: string[]): unknown => {
  let cur = v;
  for (const key of path) cur = isRecord(cur) ? cur[key] : undefined;
  return cur;
};

const wfKey = (workflow: unknown, event: unknown): string =>
  [text(workflow), text(event)].join(SEP);

interface Run {
  name: string;
  id: number;
  status: string;
  conclusion: string;
  workflow: string;
  event: string;
}

const PASSED = new Set(["SUCCESS", "NEUTRAL", "SKIPPED"]);

/** A run a newer, non-skipped run of the same check (name, workflow, event) replaced: a cancelled one left behind. */
const superseded = (run: Run, runs: readonly Run[]): boolean =>
  run.status === "COMPLETED" &&
  run.conclusion === "CANCELLED" &&
  runs.some(
    (o) =>
      o.name === run.name &&
      o.workflow === run.workflow &&
      o.event === run.event &&
      o.id > run.id &&
      (o.status !== "COMPLETED" || o.conclusion !== "SKIPPED"),
  );

/**
 * A cancelled run left over reads pending while a suite of its workflow and event is not completed on the head (its
 * newer run's check run may not exist yet); a superseded one is left out. Status contexts map by state.
 */
function flatten(
  nodes: readonly unknown[],
  running: ReadonlySet<string>,
): Check[] {
  const runs: Run[] = [];
  for (const n of nodes) {
    if (isRecord(n) && n.__typename === "CheckRun") {
      const run = at(n, "checkSuite", "workflowRun");
      runs.push({
        name: text(n.name),
        id: typeof n.databaseId === "number" ? n.databaseId : 0,
        status: text(n.status),
        conclusion: text(n.conclusion),
        workflow: text(at(run, "workflow", "name")),
        event: text(at(run, "event")),
      });
    }
  }
  const checks: Check[] = [];
  let next = 0;
  for (const n of nodes) {
    if (!isRecord(n)) continue;
    if (n.__typename !== "CheckRun") {
      const state = text(n.state);
      checks.push({
        name: text(n.context),
        bucket:
          state === "SUCCESS"
            ? "pass"
            : state === "PENDING" || state === "EXPECTED"
              ? "pending"
              : "fail",
        link: text(n.targetUrl),
      });
      continue;
    }
    const run = runs[next++];
    if (!run || superseded(run, runs)) continue;
    const bucket =
      run.status !== "COMPLETED" ||
      (run.conclusion === "CANCELLED" &&
        running.has(wfKey(run.workflow, run.event)))
        ? "pending"
        : PASSED.has(run.conclusion)
          ? "pass"
          : "fail";
    checks.push({ name: run.name, bucket, link: text(n.detailsUrl) });
  }
  return checks;
}

/** The reply of the PR query (`data.repository.pullRequest`), or undefined when it is not one. */
export function parsePrRead(body: unknown): PrRead | undefined {
  const pr = at(body, "data", "repository", "pullRequest");
  if (!isRecord(pr)) return undefined;
  const commit = list(at(pr, "commits", "nodes"))[0];
  const suites = list(at(commit, "commit", "checkSuites", "nodes"));
  const live = suites.filter(
    (s) => isRecord(s) && isRecord(s.workflowRun) && s.status !== "COMPLETED",
  );
  const running = new Set(
    live.map((s) =>
      wfKey(
        at(s, "workflowRun", "workflow", "name"),
        at(s, "workflowRun", "event"),
      ),
    ),
  );
  const names = new Set(
    live.map((s) => text(at(s, "workflowRun", "workflow", "name"))),
  );
  const oid = text(at(pr, "mergeCommit", "oid"));
  return {
    id: text(pr.id),
    url: text(pr.url),
    state: text(pr.state),
    merge: text(pr.mergeStateStatus),
    head: text(pr.headRefOid),
    base: text(pr.baseRefName),
    armed: text(at(pr, "autoMergeRequest", "enabledAt")) !== "",
    queued: pr.isInMergeQueue === true,
    queue: pr.isMergeQueueEnabled === true,
    sha: oid === "" ? "-" : oid,
    running: [...names].sort(),
    checks: flatten(
      list(at(pr, "statusCheckRollup", "contexts", "nodes")),
      running,
    ),
  };
}

/** The required check names a branch's rules reply lists (`GET rules/branches/<b>`), undefined when it is no list. */
export function requiredFromRules(body: unknown): string[] | undefined {
  if (!Array.isArray(body)) return undefined;
  return body
    .filter((r) => at(r, "type") === "required_status_checks")
    .flatMap((r) =>
      list(at(r, "parameters", "required_status_checks")).map((c) =>
        text(at(c, "context")),
      ),
    )
    .filter((n) => n !== "");
}

/** The classic protection's required names (`GET branches/<b>`), undefined when it is no object. */
export function requiredFromProtection(body: unknown): string[] | undefined {
  if (!isRecord(body)) return undefined;
  return list(
    at(body, "protection", "required_status_checks", "contexts"),
  ).filter((n): n is string => typeof n === "string" && n !== "");
}

/** True when a branch's rules reply holds a merge queue rule. */
export const hasMergeQueue = (body: unknown): boolean | undefined =>
  Array.isArray(body)
    ? body.some((r) => at(r, "type") === "merge_queue")
    : undefined;

export type Verdict =
  | { kind: "fail"; text: string }
  | { kind: "pending"; names: string[] }
  | { kind: "pass" }
  | { kind: "pass-required" };

/**
 * `fail` (with `name link, ...`) when any check on the head failed, else `pending` while a required one is pending or
 * missing, else `pass` (every check passed) or `pass-required` (only the required ones did).
 */
export function verdict(
  checks: readonly Check[],
  required: readonly string[],
): Verdict {
  const failed = checks.filter((c) => c.bucket === "fail");
  if (failed.length > 0) {
    return {
      kind: "fail",
      text: failed
        .map((c) => `${sanitize(c.name, 120)} ${sanitize(c.link, 500)}`)
        .join(", "),
    };
  }
  const names = required.filter(
    (n) =>
      !checks.some((c) => c.name === n && c.bucket === "pass") ||
      checks.some((c) => c.name === n && c.bucket === "pending"),
  );
  if (names.length > 0)
    return { kind: "pending", names: names.map((n) => sanitize(n, 120)) };
  return checks.some((c) => c.bucket === "pending")
    ? { kind: "pass-required" }
    : { kind: "pass" };
}
