import assert from "node:assert/strict";
import { test } from "node:test";
import { markdownSettings } from "./settings.mjs";
void test("markdown is on unless it is false", () => {
    assert.equal(markdownSettings({}).enabled, true);
    assert.equal(markdownSettings({ markdown: true }).enabled, true);
    assert.equal(markdownSettings({ markdown: "no" }).enabled, true);
    assert.equal(markdownSettings({ markdown: false }).enabled, false);
});
void test("markdownColors is a boolean, default true", () => {
    assert.equal(markdownSettings({}).colors, true);
    assert.equal(markdownSettings({ markdownColors: false }).colors, false);
    assert.equal(markdownSettings({ markdownColors: "no" }).colors, true);
});
