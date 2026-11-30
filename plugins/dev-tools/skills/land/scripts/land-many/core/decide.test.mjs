import { test } from "node:test";
import assert from "node:assert/strict";
import { gate, stackStep } from "./decide.mjs";
import { disarmSuffix, disarms } from "./lines.mjs";
const AT = "OPEN BLOCKED";
const pass = { kind: "pass" };
void test("a failing check ends the PR; pending and running hold it; otherwise it goes", () => {
    assert.deepEqual(gate({ kind: "fail", text: "lint u" }, ["e2e"], AT), {
        kind: "fail",
        what: "FAILED check lint u",
    });
    assert.deepEqual(gate({ kind: "pending", names: ["a", "b"] }, [], AT), {
        kind: "wait",
        last: "OPEN BLOCKED, pending: a,b",
        pending: true,
    });
    assert.deepEqual(gate(pass, ["deploy", "e2e"], AT), {
        kind: "wait",
        last: "OPEN BLOCKED, running: deploy,e2e",
        pending: false,
    });
    assert.deepEqual(gate({ kind: "pass-required" }, [], AT), { kind: "go" });
});
const top = (over = {}) => ({
    state: "OPEN",
    merge: "BLOCKED",
    queued: false,
    armed: true,
    ...over,
});
void test("an armed stack ends as a normal PR does, judged on its top layer", () => {
    assert.deepEqual(stackStep(true, "13", top({ state: "CLOSED" }), pass), {
        kind: "end",
        what: "CLOSED",
        released: false,
    });
    assert.deepEqual(stackStep(false, "13", top({ state: "CLOSED" }), pass), {
        kind: "end",
        what: "FAILED its stack's top layer 13 ended first (CLOSED)",
        released: true,
    });
    assert.deepEqual(stackStep(true, "13", top({ merge: "DIRTY" }), pass), {
        kind: "end",
        what: "DIRTY",
        released: false,
    });
    assert.deepEqual(stackStep(true, "13", top(), { kind: "fail", text: "check u" }), {
        kind: "end",
        what: "FAILED check check u",
        released: false,
    });
});
void test("an open top layer with no auto-merge request and out of the queue lost its arming", () => {
    assert.deepEqual(stackStep(true, "13", top({ armed: false }), pass), {
        kind: "dropped",
    });
    assert.deepEqual(stackStep(true, "13", top({ armed: false, queued: true }), pass), {
        kind: "armed",
    });
    assert.deepEqual(stackStep(true, "13", top({ state: "MERGED", armed: false }), pass), {
        kind: "armed",
    });
});
void test("only an end that is not a merge or a close disarms, and the suffix says whether it worked", () => {
    for (const what of ["FAILED x", "DIRTY", "TIMEOUT after 1s, x", "ERROR gh"]) {
        assert.ok(disarms(what), what);
    }
    for (const what of ["MERGED abc", "CLOSED"])
        assert.ok(!disarms(what), what);
    assert.equal(disarmSuffix(undefined), " (auto-merge disarmed)");
    assert.equal(disarmSuffix("denied"), " (auto-merge still armed: denied)");
});
