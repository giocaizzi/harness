import { test } from "node:test";
import assert from "node:assert/strict";
import { otherSuites, parseChecks, parseJobs, parseJson, parsePrView, parseRepoView, latestRuns, parseRuns, repoFromPrUrl, splitResponse, } from "./model.mjs";
void test("a job's zero times are unknown and a missing steps list is empty", () => {
    const page = parseJobs({
        total_count: 2,
        jobs: [
            {
                id: 1,
                name: "build",
                status: "queued",
                conclusion: null,
                started_at: "0001-01-01T00:00:00Z",
                completed_at: "0001-01-01T00:00:00Z",
            },
            {
                id: 2,
                name: "test",
                status: "completed",
                conclusion: "success",
                started_at: "2026-01-01T00:00:00Z",
                completed_at: "2026-01-01T00:02:03Z",
                steps: [
                    { number: 2, name: "b", status: "completed", conclusion: "success" },
                    { number: 1, name: "a", status: "completed", conclusion: null },
                ],
            },
        ],
    });
    assert.equal(page?.total, 2);
    const [queued, done] = page.jobs;
    assert.deepEqual([queued?.startedAt, queued?.completedAt, queued?.conclusion, queued?.steps], [undefined, undefined, undefined, []]);
    assert.equal((done?.completedAt ?? 0) - (done?.startedAt ?? 0), 123_000);
    assert.deepEqual(done?.steps.map((s) => s.number), [1, 2]);
});
void test("runs come oldest first and a missing name falls back to the title", () => {
    const runs = parseRuns({
        workflow_runs: [
            { id: 9, display_title: "Fix", status: "queued", html_url: "u" },
            { id: 3, name: "CI", status: "completed", conclusion: "success" },
            { nope: true },
        ],
    });
    assert.deepEqual(runs?.map((r) => [r.id, r.name, r.conclusion]), [
        [3, "CI", "success"],
        [9, "Fix", undefined],
    ]);
});
void test("readers return undefined for a shape they do not know", () => {
    assert.equal(parseRuns({ jobs: [] }), undefined);
    assert.equal(parseRuns("x"), undefined);
    assert.equal(parseJobs(null), undefined);
    assert.equal(parsePrView("not json"), undefined);
    assert.equal(parseJson("{"), undefined);
    assert.deepEqual(parseChecks(""), []);
    assert.deepEqual(parseChecks("[]"), []);
});
void test("a PR view reads its head and a check list reads whatever the exit code", () => {
    assert.deepEqual(parsePrView('{"state":"OPEN","mergeStateStatus":"BLOCKED","url":"https://github.com/acme/app/pull/1","headRefOid":"abc"}'), {
        state: "OPEN",
        mergeStateStatus: "BLOCKED",
        url: "https://github.com/acme/app/pull/1",
        headRefOid: "abc",
    });
    assert.equal(parsePrView('{"state":"OPEN","mergeStateStatus":"X"}')?.headRefOid, "");
    assert.deepEqual(parseChecks('[{"name":"a","bucket":"fail","link":"l"}]'), [
        { name: "a", bucket: "fail", link: "l" },
    ]);
});
void test("gh api -i: the rate-limit header and the body after it", () => {
    const raw = 'HTTP/2.0 200 OK\r\nX-RateLimit-Remaining: 123\r\nContent-Type: application/json\r\n\r\n{"a":1}';
    assert.deepEqual(splitResponse(raw), { remaining: 123, body: '{"a":1}' });
    assert.deepEqual(splitResponse('{"a":1}'), {
        remaining: undefined,
        body: '{"a":1}',
    });
});
void test("a PR URL gives its repo, and its host only when it is not github.com", () => {
    assert.deepEqual(repoFromPrUrl("https://github.com/acme/app/pull/12"), {
        host: undefined,
        slug: "acme/app",
    });
    assert.deepEqual(repoFromPrUrl("https://ghe.example/acme/app/pull/12"), {
        host: "ghe.example",
        slug: "acme/app",
    });
    assert.equal(repoFromPrUrl("https://github.com/acme/app"), undefined);
});
void test("gh repo view gives the slug, and the host only when it is not github.com", () => {
    const view = (url) => JSON.stringify({ nameWithOwner: "acme/app", url });
    assert.deepEqual(parseRepoView(view("https://github.com/acme/app")), {
        host: undefined,
        slug: "acme/app",
    });
    assert.deepEqual(parseRepoView(view("https://ghe.example/acme/app")), {
        host: "ghe.example",
        slug: "acme/app",
    });
    assert.deepEqual(parseRepoView('{"nameWithOwner":"acme/app"}'), {
        host: undefined,
        slug: "acme/app",
    });
    assert.equal(parseRepoView("{}"), undefined);
});
void test("check suites from other apps are counted", () => {
    assert.equal(otherSuites(JSON.stringify({
        check_suites: [
            { app: { slug: "github-actions" } },
            { app: { slug: "circleci" } },
            {},
        ],
    })), 1);
});
void test("latestRuns keeps the newest run per workflow and event", () => {
    const run = (id, workflowId, extra = {}) => ({
        id,
        name: "w",
        status: "completed",
        conclusion: "success",
        htmlUrl: "",
        ...(workflowId !== undefined && { workflowId }),
        ...extra,
    });
    // older failed + newer success: only the success stays
    const older = run(1, 7, {
        event: "pull_request",
        createdAt: "2026-01-01T00:00:00Z",
        conclusion: "failure",
    });
    const newer = run(2, 7, {
        event: "pull_request",
        createdAt: "2026-01-01T00:00:05Z",
    });
    assert.deepEqual(latestRuns([older, newer]), [newer]);
    assert.deepEqual(latestRuns([newer, older]), [newer]);
    // created_at decides before the id; a tie goes to the higher id
    const lateLowId = run(1, 7, {
        event: "push",
        createdAt: "2026-01-02T00:00:00Z",
    });
    const earlyHighId = run(9, 7, {
        event: "push",
        createdAt: "2026-01-01T00:00:00Z",
    });
    assert.deepEqual(latestRuns([lateLowId, earlyHighId]), [lateLowId]);
    const a = run(3, 7, { event: "push", createdAt: "2026-01-01T00:00:00Z" });
    const b = run(4, 7, { event: "push", createdAt: "2026-01-01T00:00:00Z" });
    assert.deepEqual(latestRuns([a, b]), [b]);
    // two events of one workflow are two checks
    const push = run(5, 7, { event: "push", createdAt: "2026-01-01T00:00:00Z" });
    const pr = run(6, 7, {
        event: "pull_request",
        createdAt: "2026-01-01T00:00:00Z",
    });
    assert.deepEqual(latestRuns([push, pr]), [push, pr]);
    // a re-run attempt keeps its run id: the same run listed twice is one run
    assert.deepEqual(latestRuns([push, { ...push, conclusion: "failure" }]).length, 1);
    // no workflow id: kept as is
    const bare = run(8, undefined);
    const bare2 = run(10, undefined);
    assert.deepEqual(latestRuns([bare, bare2]), [bare, bare2]);
});
