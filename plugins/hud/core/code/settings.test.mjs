import assert from "node:assert/strict";
import { test } from "node:test";
import { codeFrameSettings } from "./settings.mjs";
void test("defaults", () => {
    assert.deepEqual(codeFrameSettings({}), {
        enabled: true,
        width: 80,
        color: true,
    });
});
void test("off and a width in range", () => {
    assert.deepEqual(codeFrameSettings({ codeFrame: false, codeFrameWidth: 120 }), { enabled: false, width: 120, color: true });
});
void test("a width out of range or of the wrong type falls back", () => {
    for (const w of [9, 401, "90", null, NaN])
        assert.equal(codeFrameSettings({ codeFrameWidth: w }).width, 80);
});
void test("codeFrameColor is a boolean, default true", () => {
    assert.equal(codeFrameSettings({ codeFrameColor: false }).color, false);
    assert.equal(codeFrameSettings({ codeFrameColor: "no" }).color, true);
});
