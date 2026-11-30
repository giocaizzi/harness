import assert from "node:assert/strict";
import { test } from "node:test";
import { plain } from "../look/text.mjs";
import { hairline } from "./hairline.mjs";
void test("a language fills the top up to the width", () => {
    const h = hairline("ts", 12);
    assert.equal(plain(h.top), "╌╌ ts ╌╌╌╌╌╌");
    assert.equal(plain(h.bottom), "╌╌╌╌╌╌╌╌╌╌╌╌");
    assert.equal(h.top[0]?.tone, "subtle");
    assert.equal(h.bottom[0]?.tone, "subtle");
});
void test("no language: plain hairlines", () => {
    const h = hairline("", 8);
    assert.equal(plain(h.top), "╌╌╌╌╌╌╌╌");
    assert.equal(plain(h.bottom), "╌╌╌╌╌╌╌╌");
});
void test("a width smaller than the label cuts the top", () => {
    const h = hairline("typescript", 6);
    assert.equal(plain(h.top), "╌╌ ty…");
    assert.equal(plain(h.bottom), "╌╌╌╌╌╌");
});
