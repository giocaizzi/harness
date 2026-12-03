import assert from "node:assert/strict";
import { test } from "node:test";
import { card, cardLines, frame } from "../cards/card.mjs";
import type { DescribeContext } from "../cards/generic.mjs";
import { cardSettings } from "../cards/settings.mjs";
import { glyphs } from "../look/glyphs.mjs";
import type { CallStatus, ToolCall } from "../look/types.mjs";
import { cellWidth } from "../markup.mjs";
import { describe } from "./describe.mjs";

const marks = glyphs("unicode");
const ctx = { cwd: "/repo", glyphs: marks, commandMeta: true };

const bash = (command: string, status: CallStatus = "ok"): ToolCall => ({
  tool: "Bash",
  input: { command, description: "Print" },
  output: { stdout: "red", stderr: "" },
  status,
  elapsedMs: 4200,
  startedAt: null,
});

const lines = (call: ToolCall, size: number): string[] => {
  const d = describe(call, ctx);
  assert.ok(d);
  return cardLines(
    card(d, call, cardSettings({}), marks),
    frame("round"),
    size,
  );
};

void test("a command with escapes and control characters is annotated clean, at the card's width", () => {
  const out = lines(bash('printf "\x1b[31mred\x1b[0m\x07 \x85x"'), 40);
  for (const l of out) assert.equal(cellWidth(l), 40, l);
  assert.equal(out[1], '│ $ printf "red x"                     │');
  assert.doesNotMatch(out.join(""), /[\x00-\x08\x0b-\x1f\x7f-\x9f]/);
});

void test("at a narrow width a failed command is cut and its exit and time stay", () => {
  const call = {
    ...bash(
      "make validate 2>&1 | grep -B2 ERROR plugins/hud/core/some/very/long/path | head -20",
      "error",
    ),
    output: "Exit code 2\nboom",
  };
  const out = lines(call, 50);
  for (const l of out) assert.equal(cellWidth(l), 50, l);
  assert.match(out[1] ?? "", /^│ \$ make validate .*…  exit 2 · 4\.2s │$/);
  assert.match(out[0] ?? "", /✗ Print/);
});

void test("outputColor colours stdout, and stderr over the error tone; absent keeps plain", () => {
  const call: ToolCall = {
    ...bash("x"),
    output: { stdout: "\x1b[31mred\x1b[0m ok", stderr: "bad \x1b[33mwarn" },
  };
  const rowsOf = (c: DescribeContext) =>
    describe(call, c)?.sections.at(1)?.rows ?? [];
  const on = rowsOf({ ...ctx, outputColor: "ansi16" });
  assert.deepEqual(on.at(0), [
    { text: "red", fg: "ansi256(1)" },
    { text: " ok" },
  ]);
  assert.deepEqual(on.at(1), [
    { text: "bad ", tone: "error" },
    { text: "warn", fg: "ansi256(3)" },
  ]);
  assert.deepEqual(rowsOf(ctx), [
    [{ text: "red ok" }],
    [{ text: "bad warn", tone: "error" }],
  ]);
});
