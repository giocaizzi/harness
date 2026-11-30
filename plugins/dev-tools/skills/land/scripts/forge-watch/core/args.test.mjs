import { test } from "node:test";
import assert from "node:assert/strict";
import { parseArgs, usageLine } from "./args.mjs";
const parse = (argv, env = {}) => parseArgs(argv, env);
void test("a PR target is the one positional, anywhere in argv", () => {
    const want = {
        target: { mode: "pr", pr: "12" },
        interval: 5,
        timeout: 5400,
        tail: 15,
    };
    assert.deepEqual(parse(["--pr", "12", "--interval", "5"]), want);
    assert.deepEqual(parse(["--pr", "--interval", "5", "12"]), want);
    assert.deepEqual(parse(["12", "--interval", "5", "--pr"]), want);
});
void test("--pr takes its defaults from WAIT_PR_INTERVAL and WAIT_PR_TIMEOUT, a flag wins", () => {
    const env = { WAIT_PR_INTERVAL: "7", WAIT_PR_TIMEOUT: "99" };
    assert.deepEqual(parse(["--pr", "3"], env), {
        target: { mode: "pr", pr: "3" },
        interval: 7,
        timeout: 99,
        tail: 15,
    });
    assert.equal(parse(["--pr", "3", "--timeout", "8"], env)?.timeout, 8);
    assert.equal(parse(["--pr", "3"], { WAIT_PR_INTERVAL: "" })?.interval, 45);
    assert.equal(parse(["--run", "3"], env)?.interval, 15, "other modes ignore it");
});
void test("an invalid WAIT_PR_* value is usage unless a flag overrides it", () => {
    for (const bad of ["09", "5\n", "5\n6", "0", "3601", "x"]) {
        assert.equal(parse(["--pr", "3"], { WAIT_PR_INTERVAL: bad }), undefined);
    }
    assert.equal(parse(["--pr", "3", "--interval", "2"], { WAIT_PR_INTERVAL: "09" })
        ?.interval, 2);
});
void test("--run takes an id or a run URL, which picks the repo", () => {
    assert.deepEqual(parse(["--run", "77"])?.target, {
        mode: "run",
        id: "77",
        repo: undefined,
    });
    assert.deepEqual(parse(["--run", "https://github.com/acme/app/actions/runs/77/job/5"])
        ?.target, { mode: "run", id: "77", repo: { host: undefined, slug: "acme/app" } });
    assert.deepEqual(parse(["https://ghe.example/acme/app/actions/runs/9", "--run"])?.target, { mode: "run", id: "9", repo: { host: "ghe.example", slug: "acme/app" } });
});
void test("--commit takes a ref, none, or is the default with no argument", () => {
    assert.deepEqual(parse(["--commit", "main"])?.target, {
        mode: "commit",
        ref: "main",
    });
    assert.deepEqual(parse(["--commit"])?.target, {
        mode: "commit",
        ref: undefined,
    });
    assert.deepEqual(parse([])?.target, { mode: "commit", ref: undefined });
    assert.equal(parse(["--commit"])?.interval, 15);
});
const usageCases = [
    ["a positional with no mode", ["12"]],
    ["--pr without a target", ["--pr"]],
    ["--run without a target", ["--run"]],
    ["two modes", ["--pr", "--run", "12"]],
    ["two positionals", ["--pr", "12", "13"]],
    ["an unknown flag", ["--pr", "12", "--frobnicate"]],
    ["a flag missing its value", ["--pr", "12", "--interval"]],
    ["a PR that is an empty token", ["--pr", ""]],
    [
        "a run that is neither an id nor a run URL",
        ["--run", "https://github.com/acme/app/pull/3"],
    ],
];
for (const [what, argv] of usageCases) {
    void test(`usage: ${what}`, () => {
        assert.equal(parse(argv), undefined);
    });
}
const badValues = [
    ["--interval", "09"],
    ["--interval", ""],
    ["--interval", "0"],
    ["--interval", "3601"],
    ["--interval", "-5"],
    ["--interval", "1.5"],
    ["--interval", " 5"],
    ["--timeout", "86401"],
    ["--timeout", "99999999999999999999"],
    ["--timeout", "soon"],
    ["--tail", "201"],
    ["--tail", "0"],
];
for (const [flag, value] of badValues) {
    void test(`usage: ${flag} '${value}'`, () => {
        assert.equal(parse(["--pr", "12", flag, value]), undefined);
    });
}
void test("the limits themselves are valid", () => {
    const c = parse([
        "--pr",
        "12",
        "--interval",
        "3600",
        "--timeout",
        "86400",
        "--tail",
        "200",
    ]);
    assert.deepEqual([c?.interval, c?.timeout, c?.tail], [3600, 86400, 200]);
});
void test("--pr takes any token gh pr view takes: a number, a URL or a branch", () => {
    for (const pr of [
        "012",
        "x1",
        "https://github.com/acme/app/pull/3",
        "feat/x",
    ]) {
        assert.deepEqual(parse(["--pr", pr])?.target, { mode: "pr", pr });
    }
});
void test("wait-pr's usage line is its original one, any other label gets forge-watch's", () => {
    assert.equal(usageLine("wait-pr", "linux"), "usage: wait-pr.sh <pr> [--interval <1-3600 s>] [--timeout <1-86400 s>]");
    assert.equal(usageLine("wait-pr", "win32"), "usage: wait-pr.ps1 <pr> [--interval <1-3600 s>] [--timeout <1-86400 s>]");
    assert.match(usageLine("forge-watch", "linux"), /^usage: forge-watch \[--pr <n> \| --run/);
});
