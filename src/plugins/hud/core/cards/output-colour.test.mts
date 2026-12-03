import assert from "node:assert/strict";
import { test } from "node:test";
import { card, cardRows, frame } from "./card.mjs";
import { cardSettings } from "./settings.mjs";
import { describe } from "../headers/describe.mjs";
import { glyphs } from "../look/glyphs.mjs";
import { plain, width } from "../look/text.mjs";
import type { Line, ToolCall } from "../look/types.mjs";

const marks = glyphs("unicode");
const E = "\x1b";
const stdout = [
  `${E}[31mred ${E}[1;32mbold green ${E}[38;5;208morange ${E}[38;2;137;180;250mblue${E}[0m`,
  `${E}[2K${E}[1Aup${E}]0;title\x07${E}]8;;http://x\x07link${E}]8;;\x07 done\r`,
].join("\n");

const call: ToolCall = {
  tool: "Bash",
  input: { command: "swatch", description: "Swatch" },
  output: { stdout, stderr: "" },
  status: "ok",
  elapsedMs: 1000,
  startedAt: null,
};

const build = (outputColor: "full" | false, size: number): Line[] => {
  const d = describe(call, {
    cwd: "/repo",
    glyphs: marks,
    commandMeta: true,
    outputColor,
  });
  assert.ok(d);
  return cardRows(card(d, call, cardSettings({}), marks), frame("round"), size);
};

for (const size of [80, 150]) {
  void test(`colour output draws the same text as plain output at ${String(size)} cells`, () => {
    const on = build("full", size);
    const off = build(false, size);
    assert.deepEqual(on.map(plain), off.map(plain));
    for (const l of on) assert.equal(width(l), size, plain(l));
    assert.doesNotMatch(
      on.map(plain).join(""),
      /[\x00-\x08\x0b-\x1f\x7f-\x9f]/,
    );
    const fgs = on.flatMap((l) =>
      l.flatMap((s) => (s.fg === undefined ? [] : [[s.text, s.fg]])),
    );
    assert.deepEqual(fgs, [
      ["red ", "ansi256(1)"],
      ["bold green ", "ansi256(2)"],
      ["orange ", "ansi256(208)"],
      ["blue", "#89b4fa"],
    ]);
    const bold = on.flatMap((l) => l.filter((s) => s.text === "bold green "));
    assert.equal(bold.at(0)?.bold, true);
    assert.equal(
      off.flatMap((l) => l.filter((s) => s.fg !== undefined)).length,
      0,
    );
    // The frame keeps the card tone on every row.
    const tone = on.at(0)?.at(0)?.tone;
    assert.ok(tone !== undefined);
    assert.equal(on.at(-1)?.at(0)?.tone, tone);
    assert.ok(on.slice(1, -1).every((l) => l.at(0)?.tone === tone));
    assert.match(on.map(plain).join("\n"), /red bold green orange blue/);
    assert.match(on.map(plain).join("\n"), /uplink done/);
  });
}

// Collapsing keeps the last rows: a colour set on a dropped row still colours the kept row it reaches, and a colour
// reset on a dropped row does not reach a kept one; the count row above them carries no output colour.
void test("colour survives the cut without leaking", () => {
  const draw = (out: string): readonly Line[] => {
    const c2: ToolCall = { ...call, output: { stdout: out, stderr: "" } };
    const d = describe(c2, {
      cwd: "/repo",
      glyphs: marks,
      outputColor: "full",
    });
    assert.ok(d);
    const c = card(d, c2, cardSettings({ toolCardRows: 1 }), marks);
    return c.sections[1]?.rows ?? [];
  };
  const kept = draw(`${E}[31mA\nB\nC`);
  assert.equal(plain(kept[0] ?? []), "… 2 earlier lines");
  assert.ok((kept[0] ?? []).every((s) => s.fg === undefined));
  assert.deepEqual(
    (kept[1] ?? []).map((s) => [s.text, s.fg]),
    [["C", "ansi256(1)"]],
  );
  const reset = draw(`${E}[31mA\nB${E}[0m\nC`);
  assert.deepEqual(
    (reset[1] ?? []).map((s) => [s.text, s.fg]),
    [["C", undefined]],
  );
});
