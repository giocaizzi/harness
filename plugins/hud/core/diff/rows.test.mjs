import assert from "node:assert/strict";
import { test } from "node:test";
import { plain } from "../look/text.mjs";
import { diffRows } from "./rows.mjs";
const CFG = { hunks: 8, rows: 40 };
const SAMPLE = {
    oldStart: 1,
    oldLines: 5,
    newStart: 1,
    newLines: 5,
    lines: [
        " export function greet(name: string): string {",
        "-  const greeting = 'Hello'",
        "+  const greeting = 'Hi'",
        "   return `${greeting}, ${name}!`",
        " }",
        " ",
    ],
};
const text = (hunks, cfg = CFG) => diffRows(hunks, cfg).map(plain);
void test("a real Edit hunk", () => {
    assert.deepEqual(text([SAMPLE]), [
        "   1│export function greet(name: string): string {",
        "  -2│··const greeting = 'Hello'",
        "   +│··const greeting = 'Hi'",
        "   3│  return `${greeting}, ${name}!`",
        "   4│}",
    ]);
});
void test("tones, backgrounds and dim dots", () => {
    const [ctx, del, add] = diffRows([SAMPLE], CFG);
    assert.deepEqual(ctx?.slice(0, 2), [
        { text: "   1", tone: "inactive" },
        { text: "│", tone: "subtle" },
    ]);
    assert.deepEqual(del?.slice(0, 4), [
        { text: "  -2", tone: "error" },
        { text: "│", tone: "subtle" },
        { text: "·", dim: true, bg: "diffRemoved" },
        { text: "·", dim: true, bg: "diffRemoved" },
    ]);
    assert.deepEqual(add?.[0], { text: "   +", tone: "success" });
    assert.equal(add[2]?.bg, "diffAdded");
});
void test("word marks sit on the changed middle", () => {
    const [, del, add] = diffRows([SAMPLE], CFG);
    const marked = (line) => (line ?? [])
        .filter((s) => s.bg === "diffRemovedWord" || s.bg === "diffAddedWord")
        .map((s) => `${String(s.bg)}:${s.text}`)
        .join("|");
    assert.equal(marked(del), "diffRemovedWord:Hello");
    assert.equal(marked(add), "diffAddedWord:Hi");
    assert.equal(del?.find((s) => s.text === "Hello")?.bg, "diffRemovedWord");
    assert.equal(del.find((s) => s.text.startsWith("const"))?.bg, "diffRemoved");
});
void test("no word marks when the whole line changed or the runs are not lone", () => {
    const whole = {
        oldStart: 1,
        oldLines: 1,
        newStart: 1,
        newLines: 1,
        lines: ["-alpha", "+beta"],
    };
    const many = {
        oldStart: 1,
        oldLines: 2,
        newStart: 1,
        newLines: 1,
        lines: ["-a one", "-a two", "+a three"],
    };
    for (const hunk of [whole, many]) {
        for (const line of diffRows([hunk], CFG)) {
            assert.ok(line.every((s) => s.bg !== "diffRemovedWord" && s.bg !== "diffAddedWord"));
        }
    }
});
void test("tabs are two dots and the no-newline note is skipped", () => {
    const hunk = {
        oldStart: 4,
        oldLines: 1,
        newStart: 4,
        newLines: 1,
        lines: [
            "-\tx",
            "\\ No newline at end of file",
            "+y",
            "\\ No newline at end of file",
        ],
    };
    assert.deepEqual(text([hunk]), ["  -4│··x", "   +│y"]);
});
void test("a gap row separates hunks", () => {
    const second = {
        oldStart: 20,
        oldLines: 1,
        newStart: 21,
        newLines: 1,
        lines: [" tail"],
    };
    assert.deepEqual(text([SAMPLE, second]).slice(5), ["   ⋮", "  21│tail"]);
});
void test("the gutter widens past 999 lines", () => {
    const hunk = {
        oldStart: 998,
        oldLines: 3,
        newStart: 998,
        newLines: 3,
        lines: [" a", "-b", "+c", " d"],
    };
    assert.deepEqual(text([hunk]), ["  998│a", " -999│b", "    +│c", " 1000│d"]);
});
void test("the hunk limit leaves later hunks out and counts them", () => {
    const hunks = [0, 1, 2].map((n) => ({
        oldStart: n * 10 + 1,
        oldLines: 2,
        newStart: n * 10 + 1,
        newLines: 2,
        lines: [" a", " b"],
    }));
    assert.deepEqual(text(hunks, { hunks: 1, rows: 40 }), [
        "   1│a",
        "   2│b",
        "… 6 more lines",
    ]);
});
void test("the row limit cuts and counts every row left out", () => {
    const lines = Array.from({ length: 10 }, (_, i) => ` l${String(i)}`);
    const hunk = {
        oldStart: 1,
        oldLines: 10,
        newStart: 1,
        newLines: 10,
        lines,
    };
    const out = diffRows([hunk], { hunks: 8, rows: 4 });
    assert.equal(out.length, 5);
    assert.equal(plain(out[4] ?? []), "… 6 more lines");
    assert.deepEqual(out[4], [{ text: "… 6 more lines", dim: true }]);
});
void test("empty patches and pure additions and deletions", () => {
    assert.deepEqual(diffRows([], CFG), []);
    const empty = {
        oldStart: 1,
        oldLines: 0,
        newStart: 1,
        newLines: 0,
        lines: [],
    };
    assert.deepEqual(diffRows([empty], CFG), []);
    const added = {
        oldStart: 1,
        oldLines: 0,
        newStart: 1,
        newLines: 2,
        lines: ["+one", "+two"],
    };
    assert.deepEqual(text([added]), ["   +│one", "   +│two"]);
    const removed = {
        oldStart: 7,
        oldLines: 2,
        newStart: 6,
        newLines: 0,
        lines: ["-one", "-two"],
    };
    assert.deepEqual(text([removed]), ["  -7│one", "  -8│two"]);
});
void test("blank context closing a hunk is not drawn", () => {
    const hunk = (lines) => ({
        oldStart: 1,
        oldLines: lines.length,
        newStart: 1,
        newLines: lines.length,
        lines,
    });
    // After a change.
    assert.deepEqual(text([hunk(["-a", "+b", " "])]), ["  -1│a", "   +│b"]);
    // Several trailing blanks, whitespace-only ones included.
    assert.deepEqual(text([hunk([" x", "+y", " ", "   ", " "])]), [
        "   1│x",
        "   +│y",
    ]);
    // A blank between two changes stays; a blank added line stays.
    assert.deepEqual(text([hunk(["-a", " ", "+b", "+"])]), [
        "  -1│a",
        "   1│",
        "   +│b",
        "   +│",
    ]);
    // Only blank context: nothing to draw, and no gap row either.
    assert.deepEqual(text([hunk([" ", " "])]), []);
    assert.deepEqual(text([hunk([" "]), hunk([" x"])]), ["   1│x"]);
    // Dropped rows do not count as left out, and do not widen the gutter.
    assert.deepEqual(text([hunk([" a", " ", " ", " "])], { hunks: 8, rows: 1 }), [
        "   1│a",
    ]);
    const edge = {
        oldStart: 999,
        oldLines: 2,
        newStart: 999,
        newLines: 2,
        lines: [" a", " "],
    };
    assert.deepEqual(text([edge]), [" 999│a"]);
});
// xfail (strict): the dim count adds the gap row between hunks to the lines left out, so one hidden one-row hunk is
// reported as "… 2 more lines". Fails once fixed: then drop the assert.throws.
void test("xfail: a hidden hunk's gap row is not counted as a line left out", () => {
    const one = (start) => ({
        oldStart: start,
        oldLines: 1,
        newStart: start,
        newLines: 1,
        lines: [" a"],
    });
    assert.throws(() => {
        const rows = text([one(1), one(10)], { hunks: 1, rows: 40 });
        assert.equal(rows.at(-1), "… 1 more line");
    }, "XPASS: the gap row is no longer counted; make this a plain test");
});
