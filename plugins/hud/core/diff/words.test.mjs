import assert from "node:assert/strict";
import { test } from "node:test";
import { wordSegments } from "./words.mjs";
void test("marks the changed middle between a shared prefix and suffix", () => {
    const out = wordSegments("const greeting = 'Hello'", "const greeting = 'Hi'");
    assert.deepEqual(out.removed, [
        { text: "const greeting = '", marked: false },
        { text: "Hello", marked: true },
        { text: "'", marked: false },
    ]);
    assert.deepEqual(out.added, [
        { text: "const greeting = '", marked: false },
        { text: "Hi", marked: true },
        { text: "'", marked: false },
    ]);
});
void test("a pure insertion marks only the added side", () => {
    const out = wordSegments("x = 1", "x = 1 + 2");
    assert.deepEqual(out.removed, [{ text: "x = 1", marked: false }]);
    assert.deepEqual(out.added, [
        { text: "x = 1", marked: false },
        { text: " + 2", marked: true },
    ]);
});
void test("nothing is marked when the middle is the whole line", () => {
    const out = wordSegments("alpha", "beta");
    assert.deepEqual(out.removed, [{ text: "alpha", marked: false }]);
    assert.deepEqual(out.added, [{ text: "beta", marked: false }]);
});
void test("identical lines are not marked", () => {
    const out = wordSegments("same", "same");
    assert.ok(out.removed.every((s) => !s.marked));
});
