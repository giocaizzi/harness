import { test } from "node:test";
import assert from "node:assert/strict";
import { parseArgs } from "./args.mjs";
void test("arguments: PR numbers, --interval and --timeout, and the environment's defaults", () => {
    assert.deepEqual(parseArgs(["1", "22"], {}), {
        prs: ["1", "22"],
        interval: 30,
        timeout: 7200,
        requeues: 2,
    });
    assert.deepEqual(parseArgs(["--interval", "5", "7", "--timeout", "9"], {
        LAND_MANY_INTERVAL: "60",
        LAND_MANY_REQUEUES: "0",
    }), { prs: ["7"], interval: 5, timeout: 9, requeues: 0 });
    assert.equal(parseArgs(["3"], { LAND_MANY_INTERVAL: "" })?.interval, 30);
});
void test("arguments: anything else is a usage error", () => {
    for (const argv of [
        [],
        ["--interval"],
        ["--timeout", "0", "1"],
        ["--interval", "3601", "1"],
        ["--timeout", "86401", "1"],
        ["abc"],
        ["1", "-x"],
        ["012"],
        ["0"],
    ]) {
        assert.equal(parseArgs(argv, {}), undefined, JSON.stringify(argv));
    }
    assert.equal(parseArgs(["1"], { LAND_MANY_REQUEUES: "10" }), undefined);
    assert.equal(parseArgs(["1"], { LAND_MANY_TIMEOUT: "soon" }), undefined);
});
