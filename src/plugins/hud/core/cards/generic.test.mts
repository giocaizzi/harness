import assert from "node:assert/strict";
import { test } from "node:test";
import { glyphs } from "../look/glyphs.mjs";
import { plain } from "../look/text.mjs";
import type { ToolCall } from "../look/types.mjs";
import { generic } from "./generic.mjs";

const ctx = { cwd: "/repo", glyphs: glyphs("unicode") };

const call = (input: unknown, output?: unknown): ToolCall => ({
  tool: "mcp__srv__lookup",
  input,
  output,
  status: "ok",
  elapsedMs: null,
  startedAt: null,
});

void test("title is the tool glyph and name, framed", () => {
  const d = generic(call({}), ctx);
  assert.equal(d.framed, true);
  assert.equal(plain(d.title), "⚙ mcp__srv__lookup");
  assert.equal(d.title.at(0)?.bold, true);
  assert.equal(d.title.at(0)?.tone, "claude");
  assert.equal(
    plain(generic(call({}), { ...ctx, glyphs: glyphs("none") }).title),
    "mcp__srv__lookup",
  );
});

void test("intent is the first known string field, in order", () => {
  assert.equal(
    generic(call({ command: "ls", description: "List" }), ctx).intent,
    "List",
  );
  assert.equal(generic(call({ pattern: "x", url: "u" }), ctx).intent, "x");
  assert.equal(generic(call({ command: "a\nb" }), ctx).intent, "a");
});

void test("intent falls back to the input as JSON, cut to 120 chars", () => {
  assert.equal(generic(call({ n: 1 }), ctx).intent, '{"n":1}');
  const long = generic(call({ n: "x".repeat(200) }), ctx).intent;
  assert.equal(long.length, 120);
  assert.ok(long.endsWith("…"));
  assert.equal(generic(call(undefined), ctx).intent, "");
});

void test("no output yet: only the intent section", () => {
  const d = generic(call({ query: "q" }), ctx);
  assert.equal(d.sections.length, 1);
  assert.deepEqual(d.sections.at(0)?.rows.map(plain), ["q"]);
  assert.equal(d.sections.at(0)?.rows.at(0)?.at(0)?.dim, true);
  assert.equal(d.sections.at(0)?.keep, "head");
});

void test("string output becomes Output rows, tail kept", () => {
  const d = generic(call({ query: "q" }, "one\n\ttwo\x1b[0m\n"), ctx);
  const out = d.sections[1];
  assert.equal(out?.label, "Output");
  assert.equal(out.keep, "tail");
  assert.deepEqual(out.rows.map(plain), ["one", "  two"]);
});

void test("a stdout and stderr output draws stderr in the error tone", () => {
  const d = generic(call({}, { stdout: "ok\n", stderr: "bad\n" }), ctx);
  const rows = d.sections.at(1)?.rows ?? [];
  assert.deepEqual(rows.map(plain), ["ok", "bad"]);
  assert.equal(rows.at(0)?.at(0)?.tone, undefined);
  assert.equal(rows.at(1)?.at(0)?.tone, "error");
});

void test("outputColor keeps the SGR colours of string and stdout/stderr output; absent stays plain", () => {
  const out = { stdout: "\x1b[31mred\x1b[0m\n", stderr: "\x1b[32mgo\x1b[0m\n" };
  const on = { ...ctx, outputColor: "ansi16" as const };
  const coloured = generic(call({}, out), on).sections.at(1)?.rows ?? [];
  assert.deepEqual(coloured.map(plain), ["red", "go"]);
  assert.equal(coloured.at(0)?.at(0)?.fg, "ansi256(1)");
  assert.equal(coloured.at(1)?.at(0)?.fg, "ansi256(2)");
  const str = generic(call({}, "\x1b[34mb"), on).sections.at(1)?.rows ?? [];
  assert.equal(str.at(0)?.at(0)?.fg, "ansi256(4)");
  const off = generic(call({}, out), ctx).sections.at(1)?.rows ?? [];
  assert.deepEqual(off, [[{ text: "red" }], [{ text: "go", tone: "error" }]]);
  const json = generic(call({}, { a: "\x1b[31m" }), on).sections.at(1)?.rows;
  assert.ok(json?.every((r) => r.every((s) => s.fg === undefined)));
});

void test("other output is pretty JSON", () => {
  const d = generic(call({}, { a: 1 }), ctx);
  assert.deepEqual(d.sections.at(1)?.rows.map(plain), ["{", '  "a": 1', "}"]);
});
