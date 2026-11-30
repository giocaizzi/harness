import assert from "node:assert/strict";
import { test } from "node:test";
import { plain } from "../look/text.mjs";
import type { CallStatus, Line, ToolCall } from "../look/types.mjs";
import { annotate, exitMeta } from "./command.mjs";

function ann(command: string): Line {
  const line = annotate(command);
  assert.ok(line);
  return line;
}
const txt = (command: string): string => plain(ann(command));

void test("annotate: the pipeline example", () => {
  assert.equal(
    txt('make validate 2>&1 | grep -B2 "ERROR" | head -20'),
    'make validate +err → grep -B2 "ERROR" ↑ first 20',
  );
});

void test("annotate: tones", () => {
  const line = ann('grep -r "x" src');
  assert.deepEqual(line[0], { text: "grep", tone: "claude", bold: true });
  assert.deepEqual(line[2], { text: "-r", tone: "subtle" });
  assert.deepEqual(line[4], { text: '"x"', tone: "success" });
  assert.deepEqual(line[6], { text: "src" });
  assert.deepEqual(ann("a 2>&1")[2], { text: "+err", tone: "warning" });
  assert.deepEqual(ann("a | b")[1], { text: " → ", dim: true });
});

void test("annotate: |&, &&, || and ;", () => {
  assert.equal(txt("a |& b"), "a +err → b");
  assert.equal(ann("a |& b")[1]?.tone, "warning");
  assert.equal(txt("a && b || c ; d"), "a && b || c ; d");
  assert.equal(ann("a && b")[1]?.dim, true);
  assert.equal(txt("a;b"), "a ; b");
});

void test("annotate: env assignments are dim and the program follows", () => {
  const line = ann("FOO=1 BAR='x y' make test");
  assert.deepEqual(line[0], { text: "FOO=1", dim: true });
  assert.deepEqual(line[2], { text: "BAR='x y'", dim: true });
  assert.deepEqual(line[4], { text: "make", tone: "claude", bold: true });
  assert.equal(plain(line), "FOO=1 BAR='x y' make test");
});

void test("annotate: a trailing head or tail", () => {
  assert.equal(txt("ls | head"), "ls ↑ first 10");
  assert.equal(txt("ls | head -5"), "ls ↑ first 5");
  assert.equal(txt("ls | head -n 7"), "ls ↑ first 7");
  assert.equal(txt("ls | head -n7"), "ls ↑ first 7");
  assert.equal(txt("ls | tail"), "ls ↓ last 10");
  assert.equal(txt("ls | tail -n 3"), "ls ↓ last 3");
  assert.equal(ann("ls | head")[1]?.dim, true);
});

void test("annotate: other head and tail forms are normal segments", () => {
  assert.equal(txt("ls | tail -f"), "ls → tail -f");
  assert.equal(txt("ls | head file.txt"), "ls → head file.txt");
  assert.equal(txt("ls | head -n"), "ls → head -n");
  assert.equal(txt("ls | head -3 | wc"), "ls → head -3 → wc");
  assert.equal(txt("head -5"), "head -5");
  assert.equal(txt("ls && head -5"), "ls && head -5");
});

void test("annotate: multi-line and unbalanced quotes give null", () => {
  assert.equal(annotate("a\nb"), null);
  assert.equal(annotate('echo "oops'), null);
  assert.equal(annotate("echo 'oops"), null);
});

const call = (
  output: unknown,
  status: CallStatus = "error",
  elapsedMs: number | null = null,
): ToolCall => ({
  tool: "Bash",
  input: {},
  output,
  status,
  elapsedMs,
  startedAt: null,
});

void test("exitMeta: string and object outputs", () => {
  assert.deepEqual(exitMeta(call("Exit code 2\nboom", "error", 4200)), [
    { text: "exit 2 · 4.2s", tone: "error" },
  ]);
  assert.equal(plain(exitMeta(call("Error: Exit code 127\nx"))), "exit 127");
  assert.equal(
    plain(exitMeta(call({ exitCode: 1, stdout: "" }, "error", 900))),
    "exit 1 · 900ms",
  );
});

void test("exitMeta: no code, null elapsed, not an error", () => {
  assert.equal(plain(exitMeta(call("boom", "error", 1500))), "1.5s");
  assert.deepEqual(exitMeta(call("boom")), []);
  assert.deepEqual(exitMeta(call({ stdout: "" })), []);
  assert.deepEqual(exitMeta(call("Exit code 2", "ok", 100)), []);
});
