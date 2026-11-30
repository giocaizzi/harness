import { test } from "node:test";
import assert from "node:assert/strict";
import {
  hasMergeQueue,
  parsePrRead,
  requiredFromProtection,
  requiredFromRules,
  verdict,
} from "./checks.mjs";

interface RunSpec {
  name: string;
  id: number;
  status?: string;
  conclusion?: string | null;
  workflow?: string;
  event?: string;
}

const run = (r: RunSpec): unknown => ({
  __typename: "CheckRun",
  databaseId: r.id,
  name: r.name,
  status: r.status ?? "COMPLETED",
  conclusion: r.conclusion === undefined ? "SUCCESS" : r.conclusion,
  detailsUrl: `https://ci.example/${r.name}`,
  checkSuite: {
    workflowRun: {
      event: r.event ?? "pull_request",
      workflow: { name: r.workflow ?? "ci" },
    },
  },
});

const suite = (workflow: string, status: string, event = "pull_request") => ({
  status,
  workflowRun: { event, workflow: { name: workflow } },
});

const read = (
  nodes: unknown[],
  suites: unknown[] = [],
  over: Record<string, unknown> = {},
): ReturnType<typeof parsePrRead> =>
  parsePrRead({
    data: {
      repository: {
        pullRequest: {
          id: "PR_1",
          url: "https://github.com/acme/app/pull/1",
          state: "OPEN",
          mergeStateStatus: "BLOCKED",
          headRefOid: "abc",
          baseRefName: "main",
          autoMergeRequest: null,
          isInMergeQueue: false,
          isMergeQueueEnabled: true,
          mergeCommit: null,
          commits: { nodes: [{ commit: { checkSuites: { nodes: suites } } }] },
          statusCheckRollup: { contexts: { nodes } },
          ...over,
        },
      },
    },
  });

const buckets = (nodes: unknown[], suites: unknown[] = []): string[] =>
  (read(nodes, suites)?.checks ?? []).map((c) => `${c.name}:${c.bucket}`);

void test("a PR read carries its state, queue facts and merge commit", () => {
  const pr = read([], [], {
    state: "MERGED",
    mergeCommit: { oid: "sha1" },
    isInMergeQueue: true,
    autoMergeRequest: { enabledAt: "2026-01-01T00:00:00Z" },
  });
  assert.deepEqual(
    { ...pr, checks: [] },
    {
      id: "PR_1",
      url: "https://github.com/acme/app/pull/1",
      state: "MERGED",
      merge: "BLOCKED",
      head: "abc",
      base: "main",
      armed: true,
      queued: true,
      queue: true,
      sha: "sha1",
      running: [],
      checks: [],
    },
  );
  assert.equal(parsePrRead({ data: { repository: null } }), undefined);
  assert.equal(parsePrRead("<html>"), undefined);
});

void test("check runs map to pass, pending and fail", () => {
  assert.deepEqual(
    buckets([
      run({ name: "ok", id: 1 }),
      run({ name: "neutral", id: 2, conclusion: "NEUTRAL" }),
      run({ name: "skipped", id: 3, conclusion: "SKIPPED" }),
      run({ name: "running", id: 4, status: "IN_PROGRESS", conclusion: null }),
      run({ name: "bad", id: 5, conclusion: "FAILURE" }),
      run({ name: "slow", id: 6, conclusion: "TIMED_OUT" }),
    ]),
    [
      "ok:pass",
      "neutral:pass",
      "skipped:pass",
      "running:pending",
      "bad:fail",
      "slow:fail",
    ],
  );
});

void test("status contexts map by state", () => {
  const ctx = (context: string, state: string): unknown => ({
    __typename: "StatusContext",
    context,
    state,
    targetUrl: "https://ci.example/s",
  });
  assert.deepEqual(
    buckets([
      ctx("a", "SUCCESS"),
      ctx("b", "PENDING"),
      ctx("c", "EXPECTED"),
      ctx("d", "FAILURE"),
      ctx("e", "ERROR"),
    ]),
    ["a:pass", "b:pending", "c:pending", "d:fail", "e:fail"],
  );
});

void test("a cancelled run with a newer, non-skipped run of the same check is left out", () => {
  const cancel = run({ name: "t", id: 1, conclusion: "CANCELLED" });
  assert.deepEqual(buckets([cancel, run({ name: "t", id: 2 })]), ["t:pass"]);
  assert.deepEqual(
    buckets([
      cancel,
      run({ name: "t", id: 2, status: "IN_PROGRESS", conclusion: null }),
    ]),
    ["t:pending"],
  );
  // newest cancelled, or an older cancelled behind a newer skipped one, still fails
  assert.deepEqual(
    buckets([
      run({ name: "t", id: 1 }),
      run({ name: "t", id: 2, conclusion: "CANCELLED" }),
    ]),
    ["t:pass", "t:fail"],
  );
  assert.deepEqual(
    buckets([cancel, run({ name: "t", id: 2, conclusion: "SKIPPED" })]),
    ["t:fail", "t:pass"],
  );
});

void test("a run is superseded only by one of the same workflow and event, and names holding a slash do not collide", () => {
  const cancel = (workflow: string, event = "pull_request"): unknown =>
    run({ name: "t", id: 1, conclusion: "CANCELLED", workflow, event });
  assert.deepEqual(
    buckets([cancel("pr"), run({ name: "t", id: 2, workflow: "other" })]),
    ["t:fail", "t:pass"],
  );
  assert.deepEqual(buckets([cancel("ci", "push"), run({ name: "t", id: 2 })]), [
    "t:fail",
    "t:pass",
  ]);
  assert.deepEqual(
    buckets([
      run({ name: "a", id: 1, conclusion: "CANCELLED", workflow: "b/c" }),
      run({ name: "a/b", id: 2, workflow: "c" }),
    ]),
    ["a:fail", "a/b:pass"],
  );
});

void test("a cancelled run left over reads pending while a suite of its workflow and event still runs", () => {
  const cancel = run({ name: "t", id: 1, conclusion: "CANCELLED" });
  assert.deepEqual(buckets([cancel], [suite("ci", "IN_PROGRESS")]), [
    "t:pending",
  ]);
  assert.deepEqual(buckets([cancel], [suite("ci", "COMPLETED")]), ["t:fail"]);
  assert.deepEqual(buckets([cancel], [suite("other", "IN_PROGRESS")]), [
    "t:fail",
  ]);
  assert.deepEqual(buckets([cancel], [suite("ci", "IN_PROGRESS", "push")]), [
    "t:fail",
  ]);
});

void test("the running workflows are those with a suite not completed (WAITING counts), sorted once", () => {
  const pr = read(
    [],
    [
      { status: "QUEUED", workflowRun: null },
      suite("e2e", "IN_PROGRESS"),
      suite("deploy", "WAITING"),
      suite("e2e", "QUEUED"),
      suite("ci", "COMPLETED"),
    ],
  );
  assert.deepEqual(pr?.running, ["deploy", "e2e"]);
});

void test("any failing check fails the verdict with its name and link", () => {
  const checks = [
    { name: "check", bucket: "pass", link: "" },
    { name: "lint", bucket: "fail", link: "https://ci.example/lint" },
    { name: "e2e", bucket: "fail", link: "https://ci.example/e2e" },
  ];
  assert.deepEqual(verdict(checks, ["check"]), {
    kind: "fail",
    text: "lint https://ci.example/lint, e2e https://ci.example/e2e",
  });
});

void test("a required check pending or missing is pending, else pass-required or pass", () => {
  const pass = (name: string) => ({ name, bucket: "pass", link: "" });
  const wait = (name: string) => ({ name, bucket: "pending", link: "" });
  assert.deepEqual(verdict([wait("a")], ["a"]), {
    kind: "pending",
    names: ["a"],
  });
  assert.deepEqual(verdict([pass("a")], ["a", "b"]), {
    kind: "pending",
    names: ["b"],
  });
  assert.deepEqual(verdict([pass("a"), wait("a")], ["a"]), {
    kind: "pending",
    names: ["a"],
  });
  assert.deepEqual(verdict([pass("a"), wait("x")], ["a"]), {
    kind: "pass-required",
  });
  assert.deepEqual(verdict([pass("a"), pass("x")], ["a"]), { kind: "pass" });
  assert.deepEqual(verdict([pass("a")], []), { kind: "pass" });
});

void test("names that come from CI are sanitised in the verdict's text", () => {
  const v = verdict(
    [{ name: "a\u001b[31mb", bucket: "fail", link: "x\ny" }],
    [],
  );
  assert.deepEqual(v, { kind: "fail", text: "ab xy" });
});

void test("the required names come from the rules and from classic protection", () => {
  const rules = [
    { type: "deletion" },
    { type: "merge_queue" },
    {
      type: "required_status_checks",
      parameters: {
        required_status_checks: [{ context: "build" }, { context: "ci" }],
      },
    },
  ];
  assert.deepEqual(requiredFromRules(rules), ["build", "ci"]);
  assert.equal(hasMergeQueue(rules), true);
  assert.equal(hasMergeQueue([{ type: "deletion" }]), false);
  assert.equal(requiredFromRules({ message: "x" }), undefined);
  assert.equal(hasMergeQueue("x"), undefined);
  assert.deepEqual(
    requiredFromProtection({
      protection: { required_status_checks: { contexts: ["ci"] } },
    }),
    ["ci"],
  );
  assert.deepEqual(requiredFromProtection({ name: "main" }), []);
  assert.equal(requiredFromProtection([]), undefined);
});
