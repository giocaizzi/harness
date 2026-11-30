import assert from "node:assert/strict";
import { test } from "node:test";
import { conciseLine } from "./concise.mjs";
import { plain } from "../look/text.mjs";

const base = {
  clock: "13:47:02",
  status: "ok",
  glyph: "$",
  tool: "Bash",
  intent: "ls -la src",
  elapsed: "27ms",
} as const;

void test("a finished call", () => {
  const line = conciseLine(base);
  assert.equal(plain(line), "13:47:02 · $ · Bash · ls -la src · 27ms");
  assert.deepEqual(line[0], { text: "13:47:02", dim: true });
  assert.deepEqual(line[1], { text: " · ", dim: true });
  assert.deepEqual(line[2], { text: "$", tone: "success" });
  assert.deepEqual(line[4], { text: "Bash", bold: true });
  assert.deepEqual(line[6], { text: "ls -la src" });
  assert.deepEqual(line[8], { text: "27ms", dim: true });
});

void test("the glyph takes the status tone", () => {
  const tone = (status: "ok" | "error" | "running" | "interrupted") =>
    conciseLine({ ...base, status })[2]?.tone;
  assert.equal(tone("ok"), "success");
  assert.equal(tone("error"), "error");
  assert.equal(tone("running"), "claude");
  assert.equal(tone("interrupted"), "warning");
});

void test("the none glyph set skips the glyph and its separator", () => {
  assert.equal(
    plain(conciseLine({ ...base, glyph: "" })),
    "13:47:02 · Bash · ls -la src · 27ms",
  );
});

void test("without a glyph an error or interrupted call still says so", () => {
  const none = { ...base, glyph: "" };
  const failed = conciseLine({ ...none, status: "error" });
  assert.equal(plain(failed), "13:47:02 · Bash · ls -la src · 27ms · failed");
  assert.deepEqual(failed.at(-1), { text: "failed", tone: "error" });
  const stopped = conciseLine({ ...none, status: "interrupted" });
  assert.equal(
    plain(stopped),
    "13:47:02 · Bash · ls -la src · 27ms · interrupted",
  );
  assert.deepEqual(stopped.at(-1), { text: "interrupted", tone: "warning" });
  assert.equal(
    plain(conciseLine({ ...none, status: "ok" })),
    "13:47:02 · Bash · ls -la src · 27ms",
  );
  assert.equal(
    plain(conciseLine({ ...base, status: "error" })).includes("failed"),
    false,
  );
});

void test("a running call has no elapsed time yet", () => {
  assert.equal(
    plain(conciseLine({ ...base, status: "running", elapsed: "" })),
    "13:47:02 · $ · Bash · ls -la src",
  );
});

void test("no clock", () => {
  assert.equal(
    plain(conciseLine({ ...base, clock: "" })),
    "$ · Bash · ls -la src · 27ms",
  );
});

void test("a long intent is cut to 80 cells", () => {
  const line = conciseLine({ ...base, intent: "x".repeat(200) });
  assert.equal(plain(line), `13:47:02 · $ · Bash · ${"x".repeat(79)}… · 27ms`);
});
