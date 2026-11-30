import { test } from "node:test";
import assert from "node:assert/strict";
import { FakeActions, drive, harness, } from "../../forge-watch/runtime/fakes.mjs";
import { LandMany } from "./run.mjs";
const HEAD = "f".repeat(40);
const config = (over = {}) => ({
    prs: ["12"],
    interval: 30,
    timeout: 100,
    requeues: 2,
    ...over,
});
const prReply = (state, check) => ({
    stdout: JSON.stringify({
        data: {
            repository: {
                pullRequest: {
                    id: "PR_12",
                    url: "https://github.com/acme/app/pull/12",
                    state,
                    mergeStateStatus: "BLOCKED",
                    headRefOid: HEAD,
                    baseRefName: "main",
                    autoMergeRequest: null,
                    isInMergeQueue: false,
                    isMergeQueueEnabled: true,
                    mergeCommit: state === "MERGED" ? { oid: "sha12" } : null,
                    commits: { nodes: [{ commit: { checkSuites: { nodes: [] } } }] },
                    statusCheckRollup: {
                        contexts: {
                            nodes: [
                                {
                                    __typename: "CheckRun",
                                    databaseId: 1,
                                    name: "build",
                                    status: check === "pending" ? "IN_PROGRESS" : "COMPLETED",
                                    conclusion: check === "pending" ? null : "SUCCESS",
                                    detailsUrl: "https://ci.example/build",
                                    checkSuite: {
                                        workflowRun: {
                                            event: "pull_request",
                                            workflow: { name: "ci" },
                                        },
                                    },
                                },
                            ],
                        },
                    },
                },
            },
        },
    }),
});
function setup() {
    const actions = new FakeActions();
    const holder = {};
    const route = (args) => {
        if (args[0] === "repo") {
            return {
                stdout: JSON.stringify({
                    nameWithOwner: "acme/app",
                    defaultBranchRef: { name: "main" },
                }),
            };
        }
        if (args[0] === "event")
            return { code: 1, stderr: "unknown command" };
        const path = args[1] ?? "";
        if (path === "graphql") {
            // pending for the first minute, then merged
            const late = (holder.h?.clock.now() ?? 0) > Date.parse("2026-01-01T00:01:00Z");
            return late ? prReply("MERGED", "pass") : prReply("OPEN", "pending");
        }
        if (path.startsWith("repos/acme/app/rules/branches/")) {
            return {
                stdout: JSON.stringify([
                    {
                        type: "required_status_checks",
                        parameters: { required_status_checks: [{ context: "build" }] },
                    },
                ]),
            };
        }
        if (path.startsWith("repos/acme/app/branches/")) {
            return { stdout: JSON.stringify({ protection: {} }) };
        }
        return actions.route(args);
    };
    const h = harness(route);
    holder.h = h;
    return { actions, h };
}
void test("a PR waiting on a pending required check prints its head's job lines, prefixed, between rounds", async () => {
    const { actions, h } = setup();
    actions.runs = [
        {
            id: 7,
            name: "CI",
            status: "in_progress",
            jobs: [{ id: 1, name: "build", status: "queued" }],
        },
    ];
    actions.onPoll = (n) => {
        if (n === 3) {
            actions.runs[0] = {
                id: 7,
                name: "CI",
                status: "in_progress",
                jobs: [
                    {
                        id: 1,
                        name: "build",
                        status: "in_progress",
                        steps: [{ number: 1, name: "Test", status: "in_progress" }],
                    },
                ],
            };
        }
    };
    const code = await drive(h.clock, new LandMany(h.deps, config()).run());
    assert.equal(code, 0);
    assert.equal(h.out.at(-1), "PR 12: MERGED sha12");
    const lines = h.out.slice(0, -1);
    assert.ok(lines.length >= 2, lines.join("\n"));
    for (const line of lines)
        assert.match(line, /^ {2}PR 12 · CI \/ build · /);
    assert.match(lines[0] ?? "", /queued$/);
    assert.match(lines[1] ?? "", /step 1\/1 Test/);
    assert.deepEqual(h.err, [
        "land-many: gh event listen unavailable (unknown command), polling every 30s",
    ]);
});
void test("step-view errors are silent and never strike the PR", async () => {
    const { actions, h } = setup();
    actions.errors = Array.from({ length: 50 }, () => "HTTP 502: bad gateway");
    const code = await drive(h.clock, new LandMany(h.deps, config()).run());
    assert.equal(code, 0);
    assert.deepEqual(h.out, ["PR 12: MERGED sha12"]);
});
void test("a gh that is not a repo view ends the run with exit 1", async () => {
    const h = harness(() => ({ code: 1, stderr: "not a repo" }));
    const code = await drive(h.clock, new LandMany(h.deps, config()).run());
    assert.equal(code, 1);
    assert.deepEqual(h.err, ["forge-watch: gh repo view failed"]);
});
