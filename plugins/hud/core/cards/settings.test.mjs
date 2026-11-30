import assert from "node:assert/strict";
import { test } from "node:test";
import { cardSettings } from "./settings.mjs";
void test("defaults", () => {
    assert.deepEqual(cardSettings({}), {
        enabled: true,
        border: "round",
        rows: 20,
        fill: true,
        failFrame: "neutral",
        timeout: true,
        colors: true,
    });
});
void test("valid values are kept", () => {
    assert.deepEqual(cardSettings({
        toolCards: false,
        toolCardBorder: "double",
        toolCardRows: 5,
        toolCardFill: false,
        toolCardFailFrame: "state",
        toolCardTimeout: false,
        toolCardColors: false,
    }), {
        enabled: false,
        border: "double",
        rows: 5,
        fill: false,
        failFrame: "state",
        timeout: false,
        colors: false,
    });
});
void test("wrong types and out-of-range values fall back", () => {
    assert.deepEqual(cardSettings({
        toolCards: "no",
        toolCardBorder: "dotted",
        toolCardRows: 0,
        toolCardFill: 1,
        toolCardFailFrame: "red",
        toolCardTimeout: "yes",
        toolCardColors: "yes",
    }), {
        enabled: true,
        border: "round",
        rows: 20,
        fill: true,
        failFrame: "neutral",
        timeout: true,
        colors: true,
    });
    assert.equal(cardSettings({ toolCardRows: 201 }).rows, 20);
    assert.equal(cardSettings({ toolCardRows: 1.5 }).rows, 20);
    assert.equal(cardSettings({ toolCardRows: 200 }).rows, 200);
});
void test("toolCardColors is a boolean, default true", () => {
    assert.equal(cardSettings({}).colors, true);
    assert.equal(cardSettings({ toolCardColors: false }).colors, false);
    assert.equal(cardSettings({ toolCardColors: 0 }).colors, true);
});
