import assert from "node:assert/strict";
import { test } from "node:test";
import { plain, width as cells } from "../look/text.mjs";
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
void test("ascii draws - in place of ╌", () => {
    const h = hairline("ts", 12, true);
    assert.equal(plain(h.top), "-- ts ------");
    assert.equal(plain(h.bottom), "------------");
    assert.equal(plain(hairline("", 5, true).top), "-----");
});
void test("ascii cuts a long label and keeps top and bottom the same width", () => {
    const h = hairline("typescript", 6, true);
    assert.equal(plain(h.top), "-- ty…");
    assert.equal(cells(h.top), cells(h.bottom));
    for (const ascii of [false, true]) {
        for (const w of [4, 9, 20]) {
            const x = hairline("ts", w, ascii);
            assert.equal(cells(x.top), w);
            assert.equal(cells(x.bottom), w);
        }
    }
});
void test("the tone is a parameter, subtle by default", () => {
    const h = hairline("ts", 12, false, "inactive");
    assert.equal(h.top[0]?.tone, "inactive");
    assert.equal(h.bottom[0]?.tone, "inactive");
    assert.equal(hairline("ts", 12).top[0]?.tone, "subtle");
});
