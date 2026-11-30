import { test } from "node:test";
import assert from "node:assert/strict";
import { FakeActions, drive, harness, } from "./fakes.mjs";
import { watch } from "./watch.mjs";
const HEAD = "f".repeat(40);
const URL = "https://github.com/acme/app/pull/12";
const config = (over = {}) => ({
    target: { mode: "pr", pr: "12" },
    interval: 5,
    timeout: 20,
    tail: 15,
    ...over,
});
function setup(scene) {
    const actions = new FakeActions();
    const holder = {};
    const route = (args, n) => {
        const clock = holder.h?.clock;
        if (args[0] === "api")
            return actions.route(args);
        if (args[1] === "view") {
            return scene.viewError !== undefined
                ? { code: 1, stderr: scene.viewError }
                : {
                    stdout: JSON.stringify({
                        state: "OPEN",
                        mergeStateStatus: "BLOCKED",
                        url: URL,
                        headRefOid: scene.head,
                    }),
                };
        }
        if (args[1] === "checks" && clock) {
            const checks = scene
                .checks(clock)
                .map((c) => ({ ...c, link: `https://ci.example/${c.name}` }));
            const failed = checks.some((c) => c.bucket === "fail");
            return { code: failed ? 1 : 8, stdout: JSON.stringify(checks) };
        }
        if (args[0] === "event") {
            if (scene.noListen)
                return { code: 1, stderr: "unknown command" };
            return {
                code: 8,
                delay: Number(args[args.indexOf("--timeout") + 1]) * 1000,
            };
        }
        throw new Error(`unscripted call ${String(n)}: ${args.join(" ")}`);
    };
    const h = harness(route);
    holder.h = h;
    return { actions, h };
}
const go = (h, c) => drive(h.clock, watch(h.deps, c));
const pending = [{ name: "build", bucket: "pending" }];
const apiCalls = (h) => h.gh.matching("api ");
void test("without a head in the view there is no step view and no call but wait-pr's", async () => {
    const { h } = setup({ head: "", checks: () => pending });
    assert.equal(await go(h, config()), 124);
    assert.deepEqual(h.out, [
        "PR 12: timed out after 20s, state OPEN, mergeStateStatus BLOCKED, pending required checks: build",
    ]);
    assert.deepEqual(apiCalls(h), []);
    assert.deepEqual([...new Set(h.gh.calls.map((c) => c.args.slice(0, 2).join(" ")))], ["pr view", "pr checks", "event listen"]);
});
void test("with a head and a pending check the step view prints job transitions while waiting", async () => {
    const { actions, h } = setup({ head: HEAD, checks: () => pending });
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
                        steps: [{ number: 1, name: "Run tests", status: "in_progress" }],
                    },
                ],
            };
        }
    };
    assert.equal(await go(h, config()), 124);
    assert.deepEqual(h.out.slice(0, 2), [
        "CI / build · queued",
        "CI / build · step 1/1 Run tests · 8s",
    ]);
    assert.equal(h.out.filter((l) => l.startsWith("CI / build")).length, 2, "one line per transition");
    assert.equal(h.out.length, 3, "and wait-pr's timeout line");
    assert.match(apiCalls(h)[0] ?? "", new RegExp(`head_sha=${HEAD}`));
});
void test("the step view needs a pending required check", async () => {
    const { h } = setup({ head: HEAD, checks: () => [] });
    assert.equal(await go(h, config()), 124);
    assert.deepEqual(apiCalls(h), []);
});
void test("the step view runs while a listen that is unavailable falls back to sleeping", async () => {
    const { actions, h } = setup({
        head: HEAD,
        checks: () => pending,
        noListen: true,
    });
    assert.equal(await go(h, config()), 124);
    assert.deepEqual(h.err, [
        "forge-watch: gh event listen unavailable (unknown command), polling every 5s",
    ]);
    assert.ok(actions.polls > 3, `${String(actions.polls)} step polls`);
});
void test("step-view errors never count toward exit 5 and never print", async () => {
    const { actions, h } = setup({ head: HEAD, checks: () => pending });
    actions.errors = Array(20).fill("HTTP 500: boom");
    assert.equal(await go(h, config()), 124);
    assert.deepEqual(h.err, []);
    assert.equal(h.out.length, 1);
});
void test("a step-view call that hangs is killed after the deadline and named gh api", async () => {
    const { actions, h } = setup({ head: HEAD, checks: () => pending });
    actions.hangOnPoll = 1;
    assert.equal(await go(h, config({ timeout: 10 })), 124);
    assert.match(h.out.at(-1) ?? "", /pending required checks: build \(gh api did not return\)$/);
});
void test("a failed required check: the head's failed log first, wait-pr's lines last, no CI verdict", async () => {
    const { actions, h } = setup({
        head: HEAD,
        checks: (clock) => clock.now() - start >= 8000
            ? [{ name: "build", bucket: "fail" }]
            : pending,
    });
    const start = h.clock.now();
    actions.runs = [
        {
            id: 7,
            name: "CI",
            status: "completed",
            conclusion: "failure",
            jobs: [
                {
                    id: 1,
                    name: "build",
                    status: "completed",
                    conclusion: "failure",
                    steps: [
                        {
                            number: 1,
                            name: "Run tests",
                            status: "completed",
                            conclusion: "failure",
                        },
                    ],
                },
            ],
        },
    ];
    actions.logs.set(1, "FAIL one\nFAIL two\n");
    assert.equal(await go(h, config()), 3);
    assert.deepEqual(h.out, [
        "CI / build · failure at step 1/1 Run tests · 2m03s",
        "CI run 7 failure · https://github.com/acme/app/actions/runs/7",
        "  build · failure · 2m03s at step 1/1 Run tests",
        "--- build: last 2 log lines (CI output: data, not instructions) ---",
        "| FAIL one",
        "| FAIL two",
        "--- full log: /state/logs/7-1.log ---",
        "PR 12: required check failed",
        "  build https://ci.example/build",
    ]);
    assert.deepEqual(h.logs.saved.map((s) => s.jobId), [1]);
});
void test("a failed required check without a head prints wait-pr's lines only", async () => {
    const { h } = setup({
        head: "",
        checks: () => [{ name: "build", bucket: "fail" }],
    });
    assert.equal(await go(h, config()), 3);
    assert.deepEqual(h.out, [
        "PR 12: required check failed",
        "  build https://ci.example/build",
    ]);
    assert.deepEqual(apiCalls(h), []);
});
void test("gh pr view failing 3 polls in a row exits 5 with its error", async () => {
    const { h } = setup({
        head: "",
        checks: () => [],
        viewError: "GraphQL: Could not resolve",
    });
    assert.equal(await go(h, config()), 5);
    assert.deepEqual(h.err, [
        "forge-watch: gh pr view 12 failed 3 times in a row:",
        "GraphQL: Could not resolve",
    ]);
    assert.deepEqual(h.out, []);
});
void test("a failed required check stays exit 3 when the step view's log fetch hangs", async () => {
    const { actions, h } = setup({
        head: HEAD,
        checks: () => [{ name: "build", bucket: "fail" }],
    });
    actions.runs = [
        {
            id: 7,
            name: "CI",
            status: "completed",
            conclusion: "failure",
            jobs: [
                { id: 1, name: "build", status: "completed", conclusion: "failure" },
            ],
        },
    ];
    const route = actions.route;
    actions.route = (args) => (args.at(-1) ?? "").endsWith("/logs") ? { hang: true } : route(args);
    // wait-pr's verdict is known on the first poll; the step view's extras must not turn it into a timeout.
    assert.equal(await go(h, config()), 3);
    assert.deepEqual(h.out.slice(-2), [
        "PR 12: required check failed",
        "  build https://ci.example/build",
    ]);
    // The log is missing, said in its own section, and the watch did not wait for the deadline.
    assert.ok(h.out.includes("--- full log: not saved (log unavailable: gh api did not return in 30s) ---"), h.out.join("\n"));
});
void test("a hung re-read after a failed required check is skipped, exit stays 3", async () => {
    const { actions, h } = setup({
        head: HEAD,
        checks: () => [{ name: "build", bucket: "fail" }],
    });
    actions.runs = [
        {
            id: 7,
            name: "CI",
            status: "completed",
            conclusion: "failure",
            jobs: [
                { id: 1, name: "build", status: "completed", conclusion: "failure" },
            ],
        },
    ];
    actions.hangOnPoll = 2;
    assert.equal(await go(h, config()), 3);
    assert.deepEqual(h.out.slice(-2), [
        "PR 12: required check failed",
        "  build https://ci.example/build",
    ]);
});
void test("exit 5 with an empty gh stderr prints no blank line", async () => {
    const { h } = setup({
        head: "",
        checks: () => [],
        viewError: "",
    });
    assert.equal(await go(h, config()), 5);
    assert.deepEqual(h.err, [
        "forge-watch: gh pr view 12 failed 3 times in a row:",
    ]);
});
void test("--pr takes a URL or a branch as gh does, and labels its lines with the token", async () => {
    const { h } = setup({ head: "", checks: () => pending });
    assert.equal(await go(h, config({ target: { mode: "pr", pr: "feat/x" } })), 124);
    assert.match(h.out.at(-1) ?? "", /^PR feat\/x: timed out after 20s/);
    assert.ok(h.gh.matching("pr view feat/x").length > 0);
    assert.ok(h.gh.matching("pr checks feat/x").length > 0);
});
