// Review x-failures (todo until fixed): a stack armed by a call still in flight when the run is aborted, and a
// merge-async `pending` reply without a uuid.
import { test } from "node:test";
import assert from "node:assert/strict";
import { drive, harness } from "../../ci-watch/runtime/fakes.mjs";
import { LandMany } from "./run.mjs";
const HEAD = "a".repeat(40);
const config = { prs: ["11"], interval: 30, timeout: 600, requeues: 2 };
/** PR 11 on main, no queue, every check passed: it goes straight to `gh pr merge --auto`. */
const green = {
    stdout: JSON.stringify({
        data: {
            repository: {
                pullRequest: {
                    id: "PR_11",
                    url: "https://github.com/acme/app/pull/11",
                    state: "OPEN",
                    mergeStateStatus: "CLEAN",
                    headRefOid: HEAD,
                    baseRefName: "main",
                    autoMergeRequest: null,
                    isInMergeQueue: false,
                    isMergeQueueEnabled: false,
                    mergeCommit: null,
                    commits: { nodes: [{ commit: { checkSuites: { nodes: [] } } }] },
                    statusCheckRollup: { contexts: { nodes: [] } },
                },
            },
        },
    }),
};
/** gh refuses PR 11 as part of a stack; the arm and merge-async replies are the test's. */
function routeWith(arm, async) {
    return (args) => {
        const joined = args.join(" ");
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
        if (args[0] === "pr") {
            return {
                code: 1,
                stderr: "GraphQL: This pull request is part of a stack",
            };
        }
        if (joined.includes("enablePullRequestAutoMerge"))
            return arm;
        if (joined.includes("disablePullRequestAutoMerge"))
            return {};
        if (joined.includes("merge-async"))
            return async;
        if (args[1] === "graphql")
            return green;
        if (joined.includes("/rules/branches/"))
            return { stdout: "[]" };
        if (joined.includes("/branches/"))
            return { stdout: "{}" };
        return { code: 64 };
    };
}
const ticks = async (n) => {
    for (let i = 0; i < n; i++) {
        await new Promise((r) => {
            setImmediate(r);
        });
    }
};
void test("a signal while the stack's arming call is in flight still disarms the stack once that call armed it", {
    todo: "xfail: abort() skips an entry whose enablePullRequestAutoMerge is in flight (sarm 1); the call then arms the stack and the run exits leaving it armed; the sh reference had the same race, and it makes the sh TERM tests flaky under load",
}, async () => {
    const h = harness(routeWith({ delay: 2000 }, { code: 64 }));
    const land = new LandMany(h.deps, config);
    void land.run();
    for (let i = 0; i < 200 && h.gh.matching("enablePullRequestAutoMerge").length === 0; i++) {
        await ticks(1);
    }
    assert.equal(h.gh.matching("enablePullRequestAutoMerge").length, 1);
    // The signal lands now, while the arming call is still running on GitHub's side.
    await drive(h.clock, land.abort());
    // The arming call returns: GitHub armed the stack.
    while (h.clock.advance())
        await ticks(20);
    await ticks(20);
    assert.equal(h.gh.matching("disablePullRequestAutoMerge").length, 1, "the stack armed by the in-flight call was left armed");
    assert.ok(h.err.some((l) => l.startsWith("land-many: stack top 11 on exit")), h.err.join("\n"));
});
void test("a merge-async `pending` reply without a uuid requests again rather than polling `merge-async/-`", {
    todo: "xfail: the sh reference kept uuid '-' as none; asyncResult stores '-' and the next round polls merge-async/-, striking the PR",
}, async () => {
    const h = harness(routeWith({ code: 1, stderr: "refused" }, { stdout: '{"status":"pending"}' }));
    const land = new LandMany(h.deps, { ...config, timeout: 120 });
    await drive(h.clock, land.run());
    assert.deepEqual(h.gh.matching("merge-async/-"), [], "polled a request with no uuid");
    assert.ok(h.gh.matching("-X PUT repos/acme/app/pulls/11/merge-async").length > 1, "the merge was not requested again");
});
