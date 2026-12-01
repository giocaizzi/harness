import assert from "node:assert/strict";
import { test } from "node:test";
import { headerSettings } from "./settings.mjs";
void test("defaults: headers, command annotations and repo paths on", () => {
    assert.deepEqual(headerSettings({}), {
        enabled: true,
        commandMeta: true,
        pathStyle: "repo",
        outputColor: true,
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
void test("wrong types fall back", () => {
    assert.deepEqual(headerSettings({
        toolHeaders: "no",
        toolCommandMeta: 0,
        toolPathStyle: "absolute",
        toolOutputColor: "yes",
    }), { enabled: true, commandMeta: true, pathStyle: "repo", outputColor: true });
});
