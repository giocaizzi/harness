import { test } from "node:test";
import assert from "node:assert/strict";
import type { Job, Run, RunView } from "./model.mjs";
import { assess, unfinished } from "./outcome.mjs";

const run = (id: number, status: string, conclusion?: string): Run => ({
  id,
  name: `wf${String(id)}`,
  status,
  conclusion,
  htmlUrl: "",
});

const job = (id: number, status: string, conclusion?: string): Job => ({
  id,
  name: `job${String(id)}`,
  status,
  conclusion,
  startedAt: undefined,
  completedAt: undefined,
  steps: [],
});

const view = (r: Run, ...jobs: Job[]): RunView => ({ run: r, jobs });

const conclusions: [string, string][] = [
  ["success", "succeeded"],
  ["neutral", "succeeded"],
  ["skipped", "succeeded"],
  ["failure", "failed"],
  ["timed_out", "failed"],
  ["cancelled", "failed"],
  ["action_required", "failed"],
  ["startup_failure", "failed"],
];
for (const [conclusion, want] of conclusions) {
  void test(`a completed run concluding ${conclusion} is ${want}`, () => {
    assert.equal(assess([view(run(1, "completed", conclusion))]).kind, want);
  });
}

void test("no runs, or a run still going, is running", () => {
  assert.equal(assess([]).kind, "running");
  assert.equal(
    assess([view(run(1, "in_progress"), job(1, "in_progress"))]).kind,
    "running",
  );
});

void test("a failed job fails the watch while its run is still going (fail-fast)", () => {
  const out = assess([
    view(
      run(1, "in_progress"),
      job(1, "completed", "failure"),
      job(2, "in_progress"),
    ),
  ]);
  assert.deepEqual(
    out.kind === "failed" && out.failures.map((f) => f.job?.name),
    ["job1"],
  );
});

void test("a startup failure names its run, having no job", () => {
  const out = assess([view(run(4, "completed", "startup_failure"))]);
  assert.deepEqual(
    out.kind === "failed" && out.failures.map((f) => [f.run.id, f.job]),
    [[4, undefined]],
  );
});

void test("one failed run among successful ones fails", () => {
  const out = assess([
    view(run(1, "completed", "success")),
    view(run(2, "completed", "failure"), job(5, "completed", "failure")),
  ]);
  assert.equal(out.kind, "failed");
});

void test("a skipped job does not fail a run", () => {
  const out = assess([
    view(run(1, "completed", "success"), job(1, "completed", "skipped")),
  ]);
  assert.equal(out.kind, "succeeded");
});

void test("unfinished lists open jobs, or the run when it has none yet", () => {
  const parts = unfinished([
    view(
      run(1, "in_progress"),
      job(1, "completed", "success"),
      job(2, "queued"),
    ),
    view(run(2, "queued")),
    view(run(3, "completed", "success")),
  ]);
  assert.deepEqual(
    parts.map((p) => [p.run.id, p.job?.id]),
    [
      [1, 2],
      [2, undefined],
    ],
  );
});
