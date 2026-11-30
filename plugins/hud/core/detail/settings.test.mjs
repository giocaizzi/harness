import assert from "node:assert/strict";
import { test } from "node:test";
import { cardsDrawn, detailSettings, parseLevel, passesRows, } from "./settings.mjs";
void test("parseLevel accepts the four levels only", () => {
    assert.equal(parseLevel("grouped"), "grouped");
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
void test("detailSettings keeps grouped", () => {
    assert.deepEqual(detailSettings({ toolDetail: "grouped" }), {
        level: "grouped",
    });
});
void test("cards draw with toolCards on at every level but grouped", () => {
    assert.equal(cardsDrawn("detailed", true), true);
    assert.equal(cardsDrawn("concise", true), true);
    assert.equal(cardsDrawn("hidden", true), true);
    assert.equal(cardsDrawn("grouped", true), false);
    assert.equal(cardsDrawn("detailed", false), false);
});
void test("grouped and detailed pass rows on; concise and hidden draw their own", () => {
    assert.equal(passesRows("grouped"), true);
    assert.equal(passesRows("detailed"), true);
    assert.equal(passesRows("concise"), false);
    assert.equal(passesRows("hidden"), false);
});
