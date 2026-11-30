import assert from "node:assert/strict";
import { test } from "node:test";
import { detailSettings, parseLevel } from "./settings.mjs";
void test("parseLevel accepts the three levels only", () => {
    assert.equal(parseLevel("detailed"), "detailed");
    assert.equal(parseLevel("concise"), "concise");
    assert.equal(parseLevel("hidden"), "hidden");
    assert.equal(parseLevel("Concise"), null);
    assert.equal(parseLevel(3), null);
    assert.equal(parseLevel(undefined), null);
});
void test("detailSettings defaults to detailed", () => {
    assert.deepEqual(detailSettings({}), { level: "detailed" });
    assert.deepEqual(detailSettings({ toolDetail: "bogus" }), {
        level: "detailed",
    });
    assert.deepEqual(detailSettings({ toolDetail: "hidden" }), {
        level: "hidden",
    });
});
