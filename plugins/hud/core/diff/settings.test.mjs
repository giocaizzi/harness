import assert from "node:assert/strict";
import { test } from "node:test";
import { diffSettings } from "./settings.mjs";
void test("defaults", () => {
    assert.deepEqual(diffSettings({}), { enabled: true, hunks: 8, rows: 40 });
});
void test("reads valid values", () => {
    assert.deepEqual(diffSettings({ diffGutter: false, diffHunks: 3, diffRows: 500 }), {
        enabled: false,
        hunks: 3,
        rows: 500,
    });
});
void test("wrong types and out-of-range values fall back", () => {
    assert.deepEqual(diffSettings({ diffGutter: "no", diffHunks: 0, diffRows: 501 }), {
        enabled: true,
        hunks: 8,
        rows: 40,
    });
    assert.deepEqual(diffSettings({ diffHunks: "3", diffRows: 2.5 }), {
        enabled: true,
        hunks: 8,
        rows: 40,
    });
    assert.equal(diffSettings({ diffHunks: 101 }).hunks, 8);
});
