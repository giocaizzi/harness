import assert from "node:assert/strict";
import { test } from "node:test";
import { glyphSet, glyphs } from "./glyphs.mjs";
void test("glyphSet reads toolGlyphs and falls back to nerd", () => {
    assert.equal(glyphSet({}), "nerd");
    assert.equal(glyphSet({ toolGlyphs: "unicode" }), "unicode");
    assert.equal(glyphSet({ toolGlyphs: "none" }), "none");
    assert.equal(glyphSet({ toolGlyphs: "emoji" }), "nerd");
    assert.equal(glyphSet({ toolGlyphs: 3 }), "nerd");
});
void test("nerd tool icons come from the activity table", () => {
    const g = glyphs("nerd");
    assert.equal(g.tool("Bash"), "");
    assert.equal(g.tool("Agent"), "");
    assert.equal(g.tool("mcp__srv__do"), "");
    assert.equal(g.tool("Whatever"), "");
});
void test("unicode tool icons", () => {
    const g = glyphs("unicode");
    const names = [
        "Bash",
        "Read",
        "Grep",
        "Glob",
        "Edit",
        "Write",
        "NotebookEdit",
        "MultiEdit",
        "WebFetch",
        "WebSearch",
        "Agent",
        "Task",
        "mcp__a__b",
        "Other",
    ];
    assert.deepEqual(names.map((t) => g.tool(t)), ["$", "≡", "🔍", "🔍", "✎", "✎", "✎", "✎", "⊕", "⊕", "⇶", "⇶", "⚙", "•"]);
});
void test("status marks, and the empty none set", () => {
    const all = ["ok", "error", "running", "interrupted"];
    for (const set of ["nerd", "unicode"]) {
        assert.deepEqual(all.map((s) => glyphs(set).status(s)), ["✓", "✗", "⋯", "⊘"]);
    }
    const none = glyphs("none");
    assert.equal(none.tool("Bash"), "");
    assert.deepEqual(all.map((s) => none.status(s)), ["", "", "", ""]);
});
