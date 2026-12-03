import assert from "node:assert/strict";
import { test } from "node:test";
import { headerSettings } from "./settings.mjs";
void test("defaults: headers, command annotations and repo paths on", () => {
    assert.deepEqual(headerSettings({}), {
        enabled: true,
        commandMeta: true,
        pathStyle: "repo",
        outputColor: "ansi16",
    });
});
void test("valid values are kept", () => {
    assert.deepEqual(headerSettings({
        toolHeaders: false,
        toolCommandMeta: false,
        toolPathStyle: "relative",
        toolOutputColor: false,
    }), {
        enabled: false,
        commandMeta: false,
        pathStyle: "relative",
        outputColor: false,
    });
});
void test("toolOutputColor: on, full and off, and the 0.18 booleans", () => {
    const of = (v) => headerSettings({ toolOutputColor: v }).outputColor;
    assert.equal(of("on"), "ansi16");
    assert.equal(of("full"), "full");
    assert.equal(of("off"), false);
    assert.equal(of(true), "ansi16");
    assert.equal(of(false), false);
});
void test("wrong types fall back", () => {
    assert.deepEqual(headerSettings({
        toolHeaders: "no",
        toolCommandMeta: 0,
        toolPathStyle: "absolute",
        toolOutputColor: "yes",
    }), {
        enabled: true,
        commandMeta: true,
        pathStyle: "repo",
        outputColor: "ansi16",
    });
});
