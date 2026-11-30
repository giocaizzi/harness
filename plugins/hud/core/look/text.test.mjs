import assert from "node:assert/strict";
import { test } from "node:test";
import { clean, cut, fit, plain, rows, width } from "./text.mjs";
void test("plain and width join the spans", () => {
    const line = [{ text: "ab" }, { text: "漢", bold: true }];
    assert.equal(plain(line), "ab漢");
    assert.equal(width(line), 4);
});
void test("cut keeps a line that fits and ends a cut one with an ellipsis", () => {
    const line = [{ text: "hello " }, { text: "world", bold: true }];
    assert.equal(cut(line, 11), line);
    assert.deepEqual(cut(line, 8), [
        { text: "hello " },
        { text: "w", bold: true },
        { text: "…", bold: true },
    ]);
    assert.deepEqual(cut(line, 0), []);
});
void test("cut counts wide characters as two cells", () => {
    const line = [{ text: "漢字漢字" }];
    assert.equal(plain(cut(line, 5)), "漢字…");
    assert.equal(width(cut(line, 5)), 5);
    assert.equal(plain(cut(line, 4)), "漢…");
});
void test("rows strips escapes and control characters, expands tabs, drops trailing blanks", () => {
    const text = "\x1b[31mred\x1b[0m\n\ta\x07b\x1b]0;title\x07\n\n  \n";
    assert.deepEqual(rows(text), ["red", "  ab"]);
    assert.deepEqual(rows(""), []);
});
// The engine refuses a Text holding a C1 control character (U+0080 to U+009F): rows and clean drop them.
void test("rows and clean drop C1 control characters", () => {
    assert.deepEqual(rows("a\u0085b\u009bc"), ["abc"]);
    assert.equal(clean("a\u0085b"), "ab");
});
void test("fit cuts before a keep tail, and cuts it too only when it does not fit", () => {
    const line = [
        { text: "make validate +err → grep -B2 ERROR" },
        { text: "  ", keep: true },
        { text: "exit 2 · 4.2s", keep: true, tone: "error" },
    ];
    assert.equal(plain(fit(line, 30)), "make validate …  exit 2 · 4.2s");
    assert.equal(width(fit(line, 30)), 30);
    assert.equal(fit(line, 100), line);
    assert.equal(plain(fit(line, 15)), "make validate …");
});
