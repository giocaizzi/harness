// Tests for plugins/dev-tools/skills/land/scripts/land-many.mjs against a scripted `gh` on PATH (`gh` as an sh
// wrapper, `gh.cmd` on Windows), run through node on every OS and concurrently. The shim and the runner are in
// land-many-lib.mts.
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { CONCURRENCY, alive, bin, green, landMany, layer, merged, pending, queued, upper, win, } from "./land-many-lib.mjs";
const script = fileURLToPath(new URL("../plugins/dev-tools/skills/land/scripts/land-many.mjs", import.meta.url));
void describe("land-many", { concurrency: CONCURRENCY }, () => {
    void test(`an event wakes the next round long before the interval`, async () => {
        const t0 = Date.now();
        const r = await landMany({ prs: { 1: [pending, merged] }, events: 300 }, [
            "--interval",
            "60",
            "--timeout",
            "600",
            "1",
        ]);
        assert.equal(r.code, 0, r.err);
        assert.equal(r.out, "PR 1: MERGED sha1\n");
        assert.equal(r.err, "");
        assert.ok(Date.now() - t0 < 15000, "waited for the interval");
        const listen = r.log.filter((l) => l.startsWith("listen "));
        assert.equal(listen.length, 1);
        assert.match(listen[0] ?? "", /--resource https:\/\/ghes\.example\/acme\/app\/pull\/1 /);
        assert.match(listen[0] ?? "", /--event com\.github\.pull_request\.state\.changed\.v1,/);
        assert.match(listen[0] ?? "", / --timeout 60$/);
    });
    void test(`gh event listen unavailable is said once, then each interval polls`, async () => {
        const r = await landMany({
            prs: { 1: [pending, pending, queued, merged] },
            events: "unsupported",
        });
        assert.equal(r.code, 0, r.err);
        assert.equal(r.err.replace(/\r/g, ""), 'land-many: gh event listen unavailable (unknown command "event" for "gh"), polling every 1s\n');
        assert.equal(r.log.filter((l) => l.startsWith("listen ")).length, 1);
        assert.match(r.out, /^PR 1: MERGED sha1\n$/);
    });
    void test(`a listener that ignores its --timeout is stopped at timeout + 5 s, the round still ends`, async () => {
        const r = await landMany({
            prs: { 1: [pending, merged] },
            events: "hang",
        });
        assert.equal(r.code, 0, r.err);
        assert.equal(r.err.replace(/\r/g, ""), "land-many: gh event listen unavailable (still running 5s after its timeout), polling every 1s\n");
        assert.equal(r.out, "PR 1: MERGED sha1\n");
        assert.equal(r.pids.length, 1);
        for (let i = 0; i < 20 && r.pids.some(alive); i++)
            await new Promise((res) => setTimeout(res, 100));
        assert.deepEqual(r.pids.filter(alive), []);
    });
    void test(`no listener outlives the script, with two PRs open`, async () => {
        const r = await landMany({ prs: { 1: [pending, merged], 2: [pending, merged] }, events: 300 }, ["--interval", "60", "--timeout", "600", "1", "2"]);
        assert.equal(r.code, 0, r.err);
        assert.equal(r.pids.length, 2, "one listener per open PR");
        for (let i = 0; i < 20 && r.pids.some(alive); i++)
            await new Promise((res) => setTimeout(res, 100));
        assert.deepEqual(r.pids.filter(alive), []);
    });
    void test(`ready PRs are all enqueued in the same poll, then each merges`, async () => {
        const r = await landMany({
            prs: {
                11: [pending, queued, queued, merged],
                12: [pending, queued, merged],
            },
        });
        assert.equal(r.code, 0, r.err);
        assert.match(r.out, /^PR 12: MERGED sha12\nPR 11: MERGED sha11\n$/);
        const enq = r.log.filter((l) => l.startsWith("enqueue"));
        assert.deepEqual(enq, ["enqueue 11 head11", "enqueue 12 head12"]);
        assert.ok(r.log.indexOf("enqueue 12 head12") < r.log.lastIndexOf("poll 11"), "the second PR waited for the first");
    });
    void test(`a DIRTY PR is reported at once while the others go on`, async () => {
        const r = await landMany({
            prs: { 11: [{ merge: "DIRTY" }], 12: [pending, pending, queued, merged] },
        });
        assert.equal(r.code, 1, r.err);
        assert.match(r.out, /^PR 11: DIRTY\nPR 12: MERGED sha12\n$/);
    });
    void test(`any failed check on the head ends the PR with its name and link, required or not`, async () => {
        const r = await landMany({
            prs: {
                11: [{ checks: { check: "pass", lint: "fail" } }],
                12: [{ checks: { check: "status-fail" } }],
            },
        });
        assert.equal(r.code, 1, r.err);
        assert.match(r.out, /PR 11: FAILED check lint https:\/\/ci\.example\/lint\n/);
        assert.match(r.out, /PR 12: FAILED check check https:\/\/ci\.example\/check\n/);
        assert.ok(!r.log.some((l) => l.startsWith("enqueue")));
    });
    void test(`the required names come from rulesets and classic protection, and a missing one is pending`, async () => {
        const r = await landMany({
            required: ["build"],
            classic: ["ci"],
            prs: {
                11: [
                    { checks: { check: "pending" } },
                    { checks: { check: "pending", build: "pass" } },
                    {
                        checks: { check: "pending", build: "pass", ci: "pass" },
                        queued: "after-enqueue",
                    },
                    merged,
                ],
            },
        });
        assert.equal(r.code, 0, r.err);
        assert.deepEqual(r.log.filter((l) => l.startsWith("rules")), ["rules main"]);
        assert.deepEqual(r.log
            .filter((l) => l.startsWith("poll") || l.startsWith("enqueue"))
            .slice(0, 4), ["poll 11", "poll 11", "poll 11", "enqueue 11 head11"]);
    });
    void test(`a PR that falls out of the queue is enqueued again, up to the limit`, async () => {
        const back = await landMany({
            prs: {
                11: [
                    green,
                    { ...green, queued: true },
                    green,
                    { ...green, queued: true },
                    merged,
                ],
            },
        });
        assert.equal(back.code, 0, back.err);
        assert.equal(back.log.filter((l) => l.startsWith("enqueue")).length, 2);
        const stuck = await landMany({ prs: { 11: [green] } });
        assert.equal(stuck.code, 1, stuck.err);
        assert.match(stuck.out, /PR 11: FAILED left the merge queue 3 times/);
    });
    void test(`with a queue BEHIND does not matter; without one it arms auto-merge on the head once, and BEHIND ends the PR`, async () => {
        const q = await landMany({
            prs: { 11: [{ ...queued, merge: "BEHIND" }, merged] },
        });
        assert.equal(q.code, 0, q.err);
        assert.deepEqual(q.log.filter((l) => l.startsWith("enqueue")), ["enqueue 11 head11"]);
        const r = await landMany({
            prs: {
                11: [{ ...green, queue: false }, { ...green, queue: false }, merged],
                12: [{ ...green, queue: false, merge: "BEHIND" }],
            },
        });
        assert.equal(r.code, 1, r.err);
        assert.deepEqual(r.log.filter((l) => l.startsWith("merge")), ["merge 11 --auto --squash --match-head-commit head11"]);
        assert.match(r.out, /PR 12: BEHIND\n/);
        assert.match(r.out, /PR 11: MERGED sha11\n/);
    });
    void test(`where auto-merge is not allowed it merges directly once every check passed`, async () => {
        const r = await landMany({
            noAutoMerge: true,
            prs: {
                11: [
                    { checks: { check: "pass", e2e: "pending" }, queue: false },
                    { checks: { check: "pass", e2e: "pass" }, queue: false },
                    merged,
                ],
            },
        });
        assert.equal(r.code, 0, r.err);
        assert.deepEqual(r.log.filter((l) => l.startsWith("merge")), ["merge 11 --squash --match-head-commit head11"]);
    });
    void test(`the Free-plan 403 on branch protection means no required checks, so it merges directly once every check passed`, async () => {
        const r = await landMany({
            noAutoMerge: true,
            protection: "free-plan",
            prs: {
                11: [
                    { checks: { check: "pass", e2e: "pending" }, queue: false },
                    { checks: { check: "pass", e2e: "pass" }, queue: false },
                    merged,
                ],
            },
        });
        assert.equal(r.code, 0, r.err);
        assert.deepEqual(r.log.filter((l) => l.startsWith("merge")), ["merge 11 --squash --match-head-commit head11"]);
        assert.doesNotMatch(r.out, /ERROR/);
    });
    void test(`the Free-plan 403 still lets a failing check block the PR`, async () => {
        const r = await landMany({
            noAutoMerge: true,
            protection: "free-plan",
            prs: { 11: [{ checks: { check: "pass", e2e: "fail" }, queue: false }] },
        });
        assert.equal(r.code, 1);
        assert.match(r.out, /PR 11: FAILED check e2e /);
        assert.deepEqual(r.log.filter((l) => l.startsWith("merge")), []);
    });
    void test(`any other branch-protection API error is still a gh failure`, async () => {
        const r = await landMany({
            protection: "error",
            prs: { 11: [{ checks: { check: "pass" }, queue: false }] },
        });
        assert.equal(r.code, 1);
        assert.match(r.out, /PR 11: ERROR gh: Server Error \(HTTP 500\)/);
    });
    void test(`a workflow run still running on the head holds the enqueue, even with the required checks green`, async () => {
        const r = await landMany({
            prs: {
                11: [
                    { ...green, runs: { e2e: "IN_PROGRESS", ci: "COMPLETED" } },
                    { ...green, runs: { deploy: "WAITING" } },
                    queued,
                    merged,
                ],
            },
        });
        assert.equal(r.code, 0, r.err);
        assert.deepEqual(r.log
            .filter((l) => l.startsWith("poll") || l.startsWith("enqueue"))
            .slice(0, 4), ["poll 11", "poll 11", "poll 11", "enqueue 11 head11"]);
    });
    void test(`without a queue it never arms or merges while a run is in progress, and TIMEOUT names the run`, async () => {
        const r = await landMany({
            prs: {
                11: [
                    {
                        ...green,
                        queue: false,
                        runs: { e2e: "IN_PROGRESS", ci: "COMPLETED" },
                    },
                ],
                12: [{ ...green, queue: false, runs: { e2e: "QUEUED" } }],
            },
        }, ["--interval", "1", "--timeout", "2", "11", "12"]);
        assert.equal(r.code, 1, r.err);
        assert.match(r.out, /PR 11: TIMEOUT after 2s, OPEN BLOCKED, running: e2e\n/);
        assert.match(r.out, /PR 12: TIMEOUT after 2s, OPEN BLOCKED, running: e2e\n/);
        assert.ok(!r.log.some((l) => l.startsWith("merge")));
    });
    const title = "Validate PR title";
    const of = (...list) => ({ runsOf: { [title]: list } });
    void test(`a cancelled run superseded by a newer run of the same check is ignored`, async () => {
        const r = await landMany({
            required: [title],
            prs: {
                11: [
                    of("cancel", "pass"),
                    { ...of("cancel", "pass"), queued: "after-enqueue" },
                    merged,
                ],
            },
        });
        assert.equal(r.code, 0, r.err);
        assert.match(r.out, /^PR 11: MERGED sha11\n$/);
        assert.ok(r.log.includes("enqueue 11 head11"));
    });
    void test(`a cancelled newest run still fails, even after an older pass`, async () => {
        const r = await landMany({
            required: [title],
            prs: { 11: [of("pass", "cancel")] },
        });
        assert.equal(r.code, 1, r.err);
        assert.match(r.out, /PR 11: FAILED check Validate PR title /);
        assert.ok(!r.log.some((l) => l.startsWith("enqueue")));
    });
    void test(`an older failure or timeout still fails the PR behind a newer pass`, async () => {
        for (const bucket of ["fail", "timed_out"]) {
            const r = await landMany({
                required: [title],
                prs: { 11: [of(bucket, "pass")] },
            });
            assert.equal(r.code, 1, r.err);
            assert.match(r.out, /PR 11: FAILED check Validate PR title /);
            assert.ok(!r.log.some((l) => l.startsWith("enqueue")));
        }
    });
    void test(`an older cancelled run behind a newest pending one waits, never fails`, async () => {
        const r = await landMany({ required: [title], prs: { 11: [of("cancel", "pending")] } }, ["--interval", "1", "--timeout", "2", "11"]);
        assert.equal(r.code, 1, r.err);
        assert.match(r.out, /^PR 11: TIMEOUT after 2s, OPEN BLOCKED, pending: Validate PR title\n$/);
        assert.ok(!r.log.some((l) => l.startsWith("enqueue")));
    });
    void test(`a cancelled run is superseded only by a run of the same workflow and event`, async () => {
        for (const [odd, other] of [
            [
                { bucket: "cancel", workflow: "pr" },
                { bucket: "pass", workflow: "other" },
            ],
            [
                { bucket: "cancel", event: "push" },
                { bucket: "pass", workflow: "ci" },
            ],
        ]) {
            const r = await landMany({
                required: [title],
                prs: { 11: [of(odd, other)] },
            });
            assert.equal(r.code, 1, r.err);
            assert.match(r.out, /PR 11: FAILED check Validate PR title /);
        }
    });
    void test(`a newer skipped run never supersedes a cancelled one`, async () => {
        const r = await landMany({
            required: [title],
            prs: { 11: [of("cancel", "skipped")] },
        });
        assert.equal(r.code, 1, r.err);
        assert.match(r.out, /PR 11: FAILED check Validate PR title /);
        assert.ok(!r.log.some((l) => l.startsWith("enqueue")));
    });
    void test(`names holding a slash do not collide in the supersede key`, async () => {
        const r = await landMany({
            required: [title],
            prs: {
                11: [
                    {
                        runsOf: {
                            a: [{ bucket: "cancel", workflow: "b/c" }],
                            "a/b": [{ bucket: "pass", workflow: "c" }],
                        },
                    },
                ],
            },
        });
        assert.equal(r.code, 1, r.err);
        assert.match(r.out, /PR 11: FAILED check a /);
    });
    const running = { workflow: "ci", status: "IN_PROGRESS" };
    void test(`a cancelled newest run waits while its workflow and event still run on the head`, async () => {
        const r = await landMany({
            required: [title],
            prs: { 11: [{ ...of("cancel"), suites: [running] }] },
        }, ["--interval", "1", "--timeout", "2", "11"]);
        assert.equal(r.code, 1, r.err);
        assert.match(r.out, /^PR 11: TIMEOUT after 2s, OPEN BLOCKED, pending: Validate PR title\n$/);
        assert.ok(!r.log.some((l) => l.startsWith("enqueue")));
    });
    void test(`a cancelled newest run fails when another workflow or event is the one running`, async () => {
        // The verdict runs before the running-workflow step, so the cancel still fails the PR.
        for (const other of [
            { ...running, workflow: "other" },
            { ...running, event: "push" },
        ]) {
            const r = await landMany({
                required: [title],
                prs: { 11: [{ ...of("cancel"), suites: [other] }] },
            });
            assert.equal(r.code, 1, r.err);
            assert.match(r.out, /PR 11: FAILED check Validate PR title /);
        }
    });
    void test(`a cancelled newest run fails once its workflow completed with no newer check run`, async () => {
        const r = await landMany({
            required: [title],
            prs: {
                11: [
                    { ...of("cancel"), suites: [running] },
                    { ...of("cancel"), suites: [{ ...running, status: "COMPLETED" }] },
                ],
            },
        }, ["--interval", "1", "--timeout", "5", "11"]);
        assert.equal(r.code, 1, r.err);
        assert.match(r.out, /^PR 11: FAILED check Validate PR title /);
        assert.ok(!r.log.some((l) => l.startsWith("enqueue")));
    });
    void test(`a completed cancelled workflow suite does not hold the PR, a running older one does`, async () => {
        const done = { workflow: "ci", status: "COMPLETED" };
        const ok = await landMany({
            prs: {
                11: [
                    {
                        ...green,
                        suites: [
                            { ...done, conclusion: "CANCELLED" },
                            { ...done, conclusion: "SUCCESS" },
                        ],
                    },
                    { ...green, queued: "after-enqueue" },
                    merged,
                ],
            },
        });
        assert.equal(ok.code, 0, ok.err);
        assert.ok(ok.log.includes("enqueue 11 head11"));
        const held = await landMany({
            prs: {
                11: [
                    {
                        ...green,
                        suites: [
                            { workflow: "ci", status: "IN_PROGRESS" },
                            { ...done, conclusion: "SUCCESS" },
                        ],
                    },
                ],
            },
        }, ["--interval", "1", "--timeout", "2", "11"]);
        assert.equal(held.code, 1, held.err);
        assert.match(held.out, /PR 11: TIMEOUT after 2s, OPEN BLOCKED, running: ci\n/);
        assert.ok(!held.log.some((l) => l.startsWith("enqueue")));
    });
    void test(`gh's "required check is expected" refusal waits like a pending check, and TIMEOUT names it`, async () => {
        const q = await landMany({
            expected: { 11: 3 },
            prs: { 11: [queued, queued, queued, queued, queued, merged] },
        });
        assert.equal(q.code, 0, q.err + q.out);
        assert.equal(q.log.filter((l) => l.startsWith("refused")).length, 3);
        assert.deepEqual(q.log.filter((l) => l.startsWith("enqueue")), ["enqueue 11 head11"]);
        const r = await landMany({ expected: { 11: 99 }, prs: { 11: [{ ...green, queue: false }] } }, ["--interval", "1", "--timeout", "3", "11"]);
        assert.equal(r.code, 1, r.err);
        assert.match(r.out, /^PR 11: TIMEOUT after 3s, OPEN BLOCKED, waiting: GraphQL: Required status check "check" is expected\. \(mergePullRequest\)\n$/);
        assert.ok(!r.log.some((l) => l.startsWith("merge")));
    });
    void test(`a PR based on another branch is STACKED, never merged into it`, async () => {
        const r = await landMany({
            prs: { 11: [{ ...green, base: "feat/schema", queue: false }] },
        });
        assert.equal(r.code, 1, r.err);
        assert.match(r.out, /^PR 11: STACKED on feat\/schema: retarget it/);
        assert.ok(!r.log.some((l) => l.startsWith("merge") || l.startsWith("enqueue")));
    });
    const v = "X-GitHub-Api-Version: 2026-03-10";
    void test(`a stacked layer batch makes one merge-async on the top layer, never STACKED`, async () => {
        const r = await landMany({
            stack: { 11: layer(1), 12: layer(2), 13: layer(3) },
            async: { 13: ["pending", "enqueued"] },
            prs: {
                11: [queued, queued, queued, merged],
                12: [upper, upper, upper, merged],
                13: [upper, { ...upper, queued: "after-enqueue" }, merged],
            },
        });
        assert.equal(r.code, 0, r.err + r.out);
        assert.doesNotMatch(r.out, /STACKED/);
        assert.deepEqual(r.log.filter((l) => /^(merge-async|enqueue|merge )/.test(l)), [
            "enqueue 11 head11",
            `merge-async 13 merge_action=merge_queue sha=head13 ${v}`,
            `merge-async-poll 13 u13 ${v}`,
        ]);
    });
    void test(`a layer outside the batch is merged through its stack's top layer, without a queue by the default branch's rules`, async () => {
        const r = await landMany({
            stack: { 12: layer(2), 13: layer(3) },
            mergeQueue: false,
            async: { 13: ["merged"] },
            prs: { 12: [upper, merged] },
        });
        assert.equal(r.code, 0, r.err + r.out);
        assert.equal(r.out, "PR 12: MERGED sha13\n");
        assert.deepEqual(r.log.filter((l) => l.startsWith("merge-async")), [
            `merge-async 13 merge_action=default merge_method=squash sha=head13 ${v}`,
        ]);
    });
    void test(`a merge-async failed on a required check in progress is requested again, not ended`, async () => {
        const r = await landMany({
            stack: { 13: layer(3) },
            async: { 13: ["failed-in-progress", "pending", "enqueued"] },
            prs: {
                13: [
                    upper,
                    upper,
                    upper,
                    { ...upper, queued: "after-enqueue" },
                    merged,
                ],
            },
        });
        assert.equal(r.code, 0, r.err + r.out);
        assert.equal(r.out, "PR 13: MERGED sha13\n");
        assert.equal(r.log.filter((l) => l.startsWith("merge-async ")).length, 2);
    });
    void test(`a layer based on a branch but outside any stack is still STACKED`, async () => {
        const r = await landMany({ stack: {}, prs: { 11: [upper] } });
        assert.equal(r.code, 1, r.err);
        assert.match(r.out, /^PR 11: STACKED on feat\/lower: retarget it/);
        assert.ok(!r.log.some((l) => /^(merge|enqueue)/.test(l)));
    });
    void test(`a PR gh refuses as part of a stack goes through merge-async, enqueued with a queue, merged without one`, async () => {
        const r = await landMany({
            stacked: [11, 12],
            async: {
                11: ["pending", "enqueued"],
                12: ["pending", "pending", "merged"],
            },
            prs: {
                11: [queued, queued, queued, merged],
                12: [{ ...green, queue: false }],
            },
        });
        assert.equal(r.code, 0, r.err + r.out);
        assert.match(r.out, /^PR 12: MERGED sha12\nPR 11: MERGED sha11\n$/);
        assert.deepEqual(r.log.filter((l) => /^(stack-refused|merge-async|enqueue|merge )/.test(l)), [
            "stack-refused 11",
            `merge-async 11 merge_action=merge_queue sha=head11 ${v}`,
            "stack-refused 12",
            `merge-async 12 merge_action=default merge_method=squash sha=head12 ${v}`,
            `merge-async-poll 11 u11 ${v}`,
            `merge-async-poll 12 u12 ${v}`,
            `merge-async-poll 12 u12 ${v}`,
        ]);
    });
    void test(`auto-merge armed on a stack's top layer with includeStack replaces the merge-async request`, async () => {
        const r = await landMany({
            stackAutoMerge: "ok",
            stack: { 12: layer(1), 13: layer(2) },
            prs: {
                12: [upper, upper, upper, merged],
                13: [upper, upper, merged],
            },
        });
        assert.equal(r.code, 0, r.err + r.out);
        assert.match(r.out, /PR 13: MERGED sha13\n/);
        assert.match(r.out, /PR 12: MERGED sha12\n/);
        assert.deepEqual(r.log.filter((l) => /^(arm-stack|merge-async|enqueue|merge )/.test(l)), ["arm-stack 13 head13 includeStack=true"]);
    });
    const failing = {
        checks: { check: "fail" },
        base: "feat/lower",
    };
    const short = ["--interval", "1", "--timeout", "4", "13"];
    void test(`an armed native stack whose required check fails ends FAILED, never TIMEOUT, and is disarmed`, async () => {
        const r = await landMany({
            stackAutoMerge: "ok",
            stack: { 13: layer(2) },
            prs: { 13: [failing] },
        }, short);
        assert.equal(r.code, 1, r.err);
        assert.equal(r.out, "PR 13: FAILED check check https://ci.example/check (auto-merge disarmed)\n");
        assert.deepEqual(r.log.filter((l) => /^(arm-stack|disarm)/.test(l)), ["arm-stack 13 head13 includeStack=true", "disarm 13"]);
    });
    void test(`a layer whose armed top layer is outside the batch ends FAILED on the top's failing check`, async () => {
        const r = await landMany({
            stackAutoMerge: "ok",
            stack: { 12: layer(1), 13: layer(2) },
            prs: { 12: [upper], 13: [failing] },
        }, ["--interval", "1", "--timeout", "4", "12"]);
        assert.equal(r.code, 1, r.err);
        assert.equal(r.out, "PR 12: FAILED check check https://ci.example/check (auto-merge disarmed)\n");
        assert.deepEqual(r.log.filter((l) => l.startsWith("disarm")), ["disarm 13"]);
    });
    void test(`an armed native stack with a conflict ends DIRTY and is disarmed`, async () => {
        const r = await landMany({
            stackAutoMerge: "ok",
            stack: { 13: layer(2) },
            prs: { 13: [upper, { ...upper, merge: "DIRTY" }] },
        }, short);
        assert.equal(r.code, 1, r.err);
        assert.equal(r.out, "PR 13: DIRTY (auto-merge disarmed)\n");
        assert.deepEqual(r.log.filter((l) => l.startsWith("disarm")), ["disarm 13"]);
    });
    void test(`a failing disarm is reported on the line, never fatal`, async () => {
        const r = await landMany({
            stackAutoMerge: "ok",
            disarm: "refused",
            stack: { 13: layer(2) },
            prs: { 13: [failing] },
        }, short);
        assert.equal(r.code, 1, r.err);
        assert.equal(r.out, "PR 13: FAILED check check https://ci.example/check (auto-merge still armed: gh: Resource not accessible by integration)\n");
    });
    void test(`a TIMEOUT of an armed stack disarms it`, async () => {
        const r = await landMany({ stackAutoMerge: "ok", stack: { 13: layer(2) }, prs: { 13: [upper] } }, ["--interval", "1", "--timeout", "3", "13"]);
        assert.equal(r.code, 1, r.err);
        assert.match(r.out, /^PR 13: TIMEOUT after 3s, OPEN \S+, auto-merge armed on stack top 13 \(auto-merge disarmed\)\n$/);
        assert.deepEqual(r.log.filter((l) => l.startsWith("disarm")), ["disarm 13"]);
    });
    void test(`an armed stack whose auto-merge GitHub dropped falls back to one merge-async request`, async () => {
        const r = await landMany({
            stackAutoMerge: "ok",
            stack: { 13: layer(2) },
            async: { 13: ["merged"] },
            prs: { 13: [upper, { ...upper, armDropped: true }] },
        }, short);
        assert.equal(r.code, 0, r.err + r.out);
        assert.equal(r.out, "PR 13: MERGED sha13\n");
        assert.deepEqual(r.log.filter((l) => /^(arm-stack|merge-async|disarm)/.test(l)), [
            "arm-stack 13 head13 includeStack=true",
            `merge-async 13 merge_action=merge_queue sha=head13 ${v}`,
        ]);
    });
    // An armed stack that ends ERROR (three failed reads in a row) is disarmed, like one that ends FAILED, DIRTY or TIMEOUT.
    void test(`an armed stack that ends ERROR is disarmed`, async () => {
        const r = await landMany({
            stackAutoMerge: "ok",
            stack: { 13: layer(2) },
            prs: { 13: [upper, "error"] },
        }, ["--interval", "1", "--timeout", "15", "13"]);
        assert.equal(r.code, 1, r.err);
        assert.deepEqual(r.log.filter((l) => l.startsWith("disarm")), ["disarm 13"]);
        assert.match(r.out, /^PR 13: ERROR .+ \(auto-merge disarmed\)\n$/);
    });
    // A rules reply that is not JSON fails the armed round with an error that reaches the exit path, which disarms
    // the stack still armed.
    void test(`a terminating error disarms an armed stack in the finally`, async () => {
        const r = await landMany({
            stackAutoMerge: "ok",
            garbleRules: 13,
            stack: { 13: layer(2) },
            prs: { 13: [upper] },
        }, ["--interval", "1", "--timeout", "15", "13"]);
        assert.notEqual(r.code, 0, r.err);
        assert.equal(r.out, "");
        assert.deepEqual(r.log.filter((l) => /^(arm-stack|disarm)/.test(l)), ["arm-stack 13 head13 includeStack=true", "disarm 13"]);
        assert.match(r.err, /land-many: stack top 13 on exit \(auto-merge disarmed\)/);
    });
    // A PR whose first read failed has no url: it gets no listener (a `--resource -` listen fails and turns events off),
    // and a round with nothing to listen on sleeps instead of spinning to the listener's hard limit.
    void test(`a PR not read yet gets no listener, and the round still sleeps`, async () => {
        const r = await landMany({ prs: { 1: ["error", pending, merged] } });
        assert.equal(r.code, 0, r.err);
        assert.equal(r.err, "");
        assert.equal(r.out, "PR 1: MERGED sha1\n");
        const listens = r.log.filter((l) => l.startsWith("listen "));
        assert.ok(listens.length > 0);
        for (const l of listens)
            assert.match(l, /--resource https:\/\/ghes\.example\/acme\/app\/pull\/1 /);
        assert.ok(r.log.indexOf(listens[0] ?? "") >
            r.log.indexOf("poll 1", r.log.indexOf("poll 1") + 1), "listened before the first good read");
    });
    // A layer whose armed top layer, outside the batch, was closed is not CLOSED itself: it is open, so it fails with
    // the in-batch wording, and there is nothing left to disarm.
    void test(`a layer whose armed top layer closed fails naming the top layer`, async () => {
        const r = await landMany({
            stackAutoMerge: "ok",
            stack: { 12: layer(1), 13: layer(2) },
            prs: { 12: [upper], 13: [upper, { ...upper, state: "CLOSED" }] },
        }, ["--interval", "1", "--timeout", "15", "12"]);
        assert.equal(r.code, 1, r.err);
        assert.equal(r.out, "PR 12: FAILED its stack's top layer 13 ended first (CLOSED)\n");
        assert.deepEqual(r.log.filter((l) => l.startsWith("disarm")), []);
    });
    // A PR on the default branch, without a merge queue, that gh refuses as part of a stack arms itself; once GitHub
    // drops that arming, its merge is requested again.
    void test(`a self-armed stack without a queue whose arming dropped goes back to merge-async`, async () => {
        const noQueue = { ...green, queue: false };
        const r = await landMany({
            stackAutoMerge: "ok",
            stacked: [11],
            async: { 11: ["merged"] },
            prs: { 11: [noQueue, { ...noQueue, armDropped: true }] },
        }, ["--interval", "1", "--timeout", "15", "11"]);
        assert.equal(r.code, 0, r.err);
        assert.equal(r.log.filter((l) => l.startsWith("merge-async ")).length, 1);
        assert.equal(r.out, "PR 11: MERGED sha11\n");
    });
    // POSIX only (Windows has no SIGTERM): run PR 13 armed as a stack
    // top, send TERM once it is armed, and return the exit code, stderr and the shim's disarm calls.
    const terminated = async (scenario) => {
        const dir = mkdtempSync(join(tmpdir(), "land-many-"));
        const file = join(dir, "scenario.json");
        writeFileSync(file, JSON.stringify({ required: ["check"], ...scenario }));
        const env = {
            ...process.env,
            PATH: bin + delimiter + (process.env.PATH ?? ""),
            SHIM_SCENARIO: file,
            LAND_MANY_INTERVAL: "",
            LAND_MANY_TIMEOUT: "",
            LAND_MANY_REQUEUES: "",
        };
        const child = spawn(process.execPath, [script, "--interval", "1", "--timeout", "60", "13"], { env });
        let err = "";
        child.stderr.on("data", (d) => {
            err += d.toString("utf8");
        });
        const closed = new Promise((resolve) => {
            child.on("close", (code) => {
                resolve(code);
            });
        });
        const logged = () => existsSync(file + ".log") ? readFileSync(file + ".log", "utf8") : "";
        for (let i = 0; i < 100 && !logged().includes("arm-stack"); i++)
            await new Promise((r) => setTimeout(r, 100));
        assert.match(logged(), /arm-stack 13 /);
        child.kill("SIGTERM");
        const code = await closed;
        const disarms = logged()
            .trim()
            .split("\n")
            .filter((l) => l.startsWith("disarm"));
        return { code, err, disarms };
    };
    if (!win)
        void test("TERM disarms an armed stack not done yet", async () => {
            const r = await terminated({
                stackAutoMerge: "ok",
                stack: { 13: layer(2) },
                prs: { 13: [upper] },
            });
            assert.equal(r.code, 143, r.err);
            assert.deepEqual(r.disarms, ["disarm 13"]);
            assert.match(r.err, /land-many: stack top 13 on exit \(auto-merge disarmed\)/);
        });
    // A disarm on exit that gh refuses says so (the `finish` suffix), never that the stack was disarmed.
    if (!win)
        void test("a refused disarm on TERM is reported still armed", async () => {
            const r = await terminated({
                stackAutoMerge: "ok",
                disarm: "refused",
                stack: { 13: layer(2) },
                prs: { 13: [upper] },
            });
            assert.equal(r.code, 143, r.err);
            assert.deepEqual(r.disarms, ["disarm 13"]);
            assert.match(r.err, /land-many: stack top 13 on exit \(auto-merge still armed: .+\)/);
            assert.doesNotMatch(r.err, /auto-merge disarmed/);
        });
    void test(`a PR gh refuses as part of a stack arms itself with includeStack, no merge-async`, async () => {
        const r = await landMany({
            stackAutoMerge: "ok",
            stacked: [11],
            prs: { 11: [green, green, merged] },
        });
        assert.equal(r.code, 0, r.err + r.out);
        assert.equal(r.out, "PR 11: MERGED sha11\n");
        assert.deepEqual(r.log.filter((l) => /^(stack-refused|arm-stack|merge-async|enqueue|merge )/.test(l)), ["stack-refused 11", "arm-stack 11 head11 includeStack=true"]);
    });
    void test(`a refused arming is tried once, then merge-async goes out as before`, async () => {
        const r = await landMany({
            stacked: [11],
            async: { 11: ["pending", "pending", "merged"] },
            prs: { 11: [green] },
        });
        assert.equal(r.code, 0, r.err + r.out);
        assert.equal(r.out, "PR 11: MERGED sha11\n");
        assert.deepEqual(r.log.filter((l) => /^(arm-stack|merge-async )/.test(l)), [
            "arm-stack 11 head11 includeStack=true",
            `merge-async 11 merge_action=merge_queue sha=head11 ${v}`,
        ]);
    });
    void test(`a failed merge-async request ends the PR with its message`, async () => {
        const r = await landMany({
            stacked: [11],
            async: { 11: ["pending", "failed"] },
            prs: { 11: [green] },
        });
        assert.equal(r.code, 1, r.err);
        assert.match(r.out, /^PR 11: FAILED merge-async: Required status check "check" is failing\n$/);
    });
    void test(`a merge-async 409 polls the pending request it names, never a new one`, async () => {
        const r = await landMany({
            stacked: [11],
            async: { 11: ["conflict", "merged"] },
            prs: { 11: [green] },
        });
        assert.equal(r.code, 0, r.err);
        assert.match(r.out, /^PR 11: MERGED sha11\n$/);
        assert.equal(r.log.filter((l) => l.startsWith("merge-async ")).length, 1);
        assert.ok(r.log.some((l) => l.startsWith("merge-async-poll 11 u11 ")), r.log.join("\n"));
    });
    void test(`a merge-async request still pending at the deadline is a TIMEOUT naming it, never an ERROR`, async () => {
        const r = await landMany({ stacked: [11], async: { 11: ["pending"] }, prs: { 11: [green] } }, ["--interval", "1", "--timeout", "4", "11"]);
        assert.equal(r.code, 1, r.err);
        assert.match(r.out, /^PR 11: TIMEOUT after 4s, OPEN BLOCKED, merge-async pending u11\n$/);
        assert.equal(r.log.filter((l) => l.startsWith("merge-async ")).length, 1);
    });
    void test(`a PR outside a stack never calls merge-async`, async () => {
        const r = await landMany({
            stacked: [],
            async: {},
            prs: { 11: [queued, merged], 12: [{ ...green, queue: false }, merged] },
        });
        assert.equal(r.code, 0, r.err);
        assert.deepEqual(r.log.filter((l) => /^(stack-refused|merge-async|enqueue|merge )/.test(l)), [
            "enqueue 11 head11",
            "merge 12 --auto --squash --match-head-commit head12",
        ]);
    });
    void test(`gh failing 3 polls in a row is an ERROR`, async () => {
        const r = await landMany({ prs: { 12: ["error"] } });
        assert.equal(r.code, 1, r.err);
        assert.match(r.out, /^PR 12: ERROR HTTP 502: bad gateway\n$/);
    });
    void test(`the timeout ends every open PR with its last state`, async () => {
        const r = await landMany({ prs: { 11: [pending] } }, [
            "--interval",
            "1",
            "--timeout",
            "1",
            "11",
        ]);
        assert.equal(r.code, 1, r.err);
        assert.match(r.out, /^PR 11: TIMEOUT after 1s, OPEN BLOCKED, pending: check\n$/);
    });
    void test(`bad arguments exit 2`, async () => {
        for (const args of [
            [],
            ["--interval"],
            ["--timeout", "0", "1"],
            ["abc"],
            ["1", "-x"],
            ["012"],
        ]) {
            assert.equal((await landMany({}, args)).code, 2, JSON.stringify(args));
        }
    });
});
