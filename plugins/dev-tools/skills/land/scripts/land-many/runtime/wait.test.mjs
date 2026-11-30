// land-many's step view between rounds: its own call limit, its slower gap, and nothing new after a signal.
import { test } from "node:test";
import assert from "node:assert/strict";
import { FakeActions, drive, harness, } from "../../forge-watch/runtime/fakes.mjs";
import { LandMany } from "./run.mjs";
const HEAD = "e".repeat(40);
const T0 = Date.parse("2026-01-01T00:00:00Z");
const prReply = (merged) => ({
    stdout: JSON.stringify({
        data: {
            repository: {
                pullRequest: {
                    id: "PR_13",
                    url: "https://github.com/acme/app/pull/13",
                    state: merged ? "MERGED" : "OPEN",
                    mergeStateStatus: "BLOCKED",
                    headRefOid: HEAD,
                    baseRefName: "main",
                    autoMergeRequest: null,
                    isInMergeQueue: false,
                    isMergeQueueEnabled: true,
                    mergeCommit: merged ? { oid: "sha13" } : null,
                    commits: { nodes: [{ commit: { checkSuites: { nodes: [] } } }] },
                    statusCheckRollup: {
                        contexts: {
                            nodes: [
                                {
                                    __typename: "CheckRun",
                                    databaseId: 1,
                                    name: "build",
                                    status: merged ? "COMPLETED" : "IN_PROGRESS",
                                    conclusion: merged ? "SUCCESS" : null,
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
/** PR 13 waits on a pending required check until `mergedAfterMs`, then reads merged; no event listener. */
function setup(mergedAfterMs) {
    const actions = new FakeActions();
    actions.runs = [
        {
            id: 9,
            name: "CI",
            status: "in_progress",
            jobs: [{ id: 1, name: "build", status: "in_progress" }],
        },
    ];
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
            return prReply((holder.h?.clock.now() ?? T0) - T0 >= mergedAfterMs);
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
const config = (over = {}) => ({
    prs: ["13"],
    interval: 30,
    timeout: 600,
    requeues: 2,
    ...over,
});
/** The times, in seconds from the start, of the calls whose joined arguments contain `part`. */
const secondsOf = (h, part) => h.gh.calls
    .filter((c) => c.args.join(" ").includes(part))
    .map((c) => (c.at - T0) / 1000);
void test("a hung step-view poll is cut at 15 s and never holds the next round to the deadline", async () => {
    const { actions, h } = setup(45_000);
    actions.hangOnPoll = 1;
    const code = await drive(h.clock, new LandMany(h.deps, config()).run());
    assert.equal(code, 0);
    assert.equal(h.out.at(-1), "PR 13: MERGED sha13");
    // rounds every 30 s: the hung poll started at 0 and was cut at 15, before the first wait ended
    assert.deepEqual(secondsOf(h, "graphql").slice(0, 2), [0, 30]);
    // the next poll follows the cut one 3 s later (the first minute's gap)
    const runs = secondsOf(h, "actions/runs?head_sha=");
    assert.deepEqual(runs.slice(0, 2), [0, 18], runs.join(","));
});
void test("after the first minute land-many's step view polls every 30 s, not forge-watch's 15 s", async () => {
    const { h } = setup(240_000);
    const code = await drive(h.clock, new LandMany(h.deps, config({ interval: 120 })).run());
    assert.equal(code, 0);
    const late = secondsOf(h, "actions/runs?head_sha=").filter((s) => s >= 60);
    assert.ok(late.length >= 3, late.join(","));
    for (let i = 1; i < late.length; i++) {
        const gap = (late[i] ?? 0) - (late[i - 1] ?? 0);
        assert.ok(gap >= 30, `step polls ${String(gap)} s apart: ${late.join(",")}`);
    }
});
void test("after a signal no round, listener or step-view poll starts", async () => {
    const { h } = setup(Number.POSITIVE_INFINITY);
    const land = new LandMany(h.deps, config());
    void land.run();
    // let the first round and the first wait (with its step view) start
    for (let i = 0; i < 50 && h.gh.matching("head_sha=").length === 0; i++) {
        await new Promise((r) => {
            setImmediate(r);
        });
    }
    assert.ok(h.gh.matching("head_sha=").length > 0);
    await drive(h.clock, land.abort());
    const before = h.gh.calls.length;
    for (let i = 0; i < 200 && h.clock.advance(); i++) {
        await new Promise((r) => {
            setImmediate(r);
        });
    }
    assert.deepEqual(h.gh.calls.slice(before).map((c) => c.args.join(" ")), [], "a gh call started after the signal");
});
