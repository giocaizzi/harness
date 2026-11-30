import assert from "node:assert/strict";
import { test } from "node:test";
import { plain } from "../look/text.mjs";
import { noticeLine } from "./notice.mjs";
void test("a warning leads with a bold warning label", () => {
    const line = noticeLine("warning: disk is nearly full", null);
    assert.equal(plain(line), "Warning: disk is nearly full");
    assert.deepEqual(line[0], { text: "Warning: ", tone: "warning", bold: true });
});
void test("a text that already says Warning: is not repeated", () => {
    assert.equal(plain(noticeLine("Warning: low on memory", null)), "Warning: low on memory");
});
void test("an error leads with a bold error label", () => {
    const line = noticeLine("error: Build failed", null);
    assert.equal(plain(line), "Error: Build failed");
    assert.deepEqual(line[0], { text: "Error: ", tone: "error", bold: true });
});
void test("anything else is dim with a reference mark", () => {
    const line = noticeLine("Session saved", null);
    assert.equal(plain(line), "※ Session saved");
    assert.deepEqual(line, [
        { text: "※ ", dim: true },
        { text: "Session saved", dim: true },
    ]);
});
void test("the command follows in the suggestion tone, one slash only", () => {
    const a = noticeLine("Session saved", "resume");
    const b = noticeLine("Session saved", "/resume");
    assert.equal(plain(a), "※ Session saved /resume");
    assert.deepEqual(a, b);
    assert.deepEqual(a[2], { text: " /resume", tone: "suggestion" });
});
void test("only a leading label sets the tone, and the label is not repeated", () => {
    const cases = [
        ["Warn: x", "Warning: x"],
        ["warning x", "Warning: x"],
        ["Error: x", "Error: x"],
        ["Error: boom", "Error: boom"],
        ["No errors found", "※ No errors found"],
        ["errors: 0", "※ errors: 0"],
    ];
    for (const [text, drawn] of cases)
        assert.equal(plain(noticeLine(text, null)), drawn, text);
});
