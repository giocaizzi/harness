import assert from "node:assert/strict";
import { test } from "node:test";
import { glyphs } from "../look/glyphs.mjs";
import { plain } from "../look/text.mjs";
import type { CallStatus, Described, Line, ToolCall } from "../look/types.mjs";
import { card, cardLines, collapse, compact, frame } from "./card.mjs";
import type { CardSettings } from "./settings.mjs";

const cfg: CardSettings = {
  enabled: true,
  border: "round",
  rows: 3,
  fill: true,
};

const call = (
  status: CallStatus,
  elapsedMs: number | null = null,
): ToolCall => ({
  tool: "Bash",
  input: {},
  output: undefined,
  status,
  elapsedMs,
  startedAt: null,
});

const lines = (...texts: string[]): Line[] => texts.map((text) => [{ text }]);

const described: Described = {
  framed: true,
  title: [{ text: "Bash", bold: true }],
  intent: "list",
  stats: [],
  sections: [
    { rows: lines("ls -la"), keep: "head" },
    { label: "Output", rows: lines("a", "b"), keep: "tail" },
  ],
};

void test("collapse keeps short sections as they are", () => {
  assert.deepEqual(collapse(lines("a", "b"), "tail", 2), lines("a", "b"));
});

void test("collapse drops from the start with a first dim row", () => {
  const out = collapse(lines("1", "2", "3", "4", "5"), "tail", 2);
  assert.deepEqual(out.map(plain), ["… 3 earlier lines", "4", "5"]);
  assert.equal(out.at(0)?.at(0)?.dim, true);
});

void test("collapse drops from the end with a last dim row", () => {
  const out = collapse(lines("1", "2", "3", "4"), "head", 2);
  assert.deepEqual(out.map(plain), ["1", "2", "… 2 more lines"]);
  assert.equal(out.at(2)?.at(0)?.dim, true);
});

void test("collapse says line for one", () => {
  assert.deepEqual(collapse(lines("1", "2"), "tail", 1).map(plain), [
    "… 1 earlier line",
    "2",
  ]);
  assert.deepEqual(collapse(lines("1", "2"), "head", 1).map(plain), [
    "1",
    "… 1 more line",
  ]);
});

void test("frame has the four borders", () => {
  assert.equal(frame("round").tl, "╭");
  assert.equal(frame("single").tl, "┌");
  assert.equal(frame("bold").tl, "┏");
  assert.equal(frame("double").tl, "╔");
});

void test("card tone and fill follow the status", () => {
  const table: [CallStatus, string, string][] = [
    ["error", "error", "memoryBackgroundColor"],
    ["interrupted", "warning", "memoryBackgroundColor"],
    ["running", "claude", "userMessageBackground"],
    ["ok", "subtle", "bashMessageBackgroundColor"],
  ];
  for (const [status, tone, fill] of table) {
    const c = card(described, call(status), cfg);
    assert.equal(c.tone, tone);
    assert.equal(c.fill, fill);
  }
  assert.equal(
    card(described, call("ok"), { ...cfg, fill: false }).fill,
    undefined,
  );
});

void test("card top joins title and stats, bottom is the elapsed time", () => {
  const d: Described = {
    ...described,
    stats: [{ text: "+1/-1", dim: true }],
  };
  const c = card(d, call("ok", 27), cfg);
  assert.equal(plain(c.top), "Bash +1/-1");
  assert.equal(plain(c.bottom), "⏱ 27ms");
  assert.equal(plain(card(d, call("ok"), cfg).bottom), "");
});

void test("a running call shows its time only from one second", () => {
  assert.equal(plain(card(described, call("running", 999), cfg).bottom), "");
  assert.equal(
    plain(card(described, call("running", 2500), cfg).bottom),
    "⏱ 2.5s",
  );
});

void test("card collapses its sections and keeps their labels", () => {
  const d: Described = {
    ...described,
    sections: [
      { label: "Output", rows: lines("1", "2", "3", "4", "5"), keep: "tail" },
    ],
  };
  const c = card(d, call("ok"), cfg);
  assert.equal(c.sections.at(0)?.label, "Output");
  assert.deepEqual(c.sections.at(0)?.rows.map(plain), [
    "… 2 earlier lines",
    "3",
    "4",
    "5",
  ]);
});

void test("compact: status glyph, title, stats, then the sections", () => {
  const d: Described = {
    framed: false,
    title: [{ text: "Grep: TODO" }],
    intent: "TODO",
    stats: [{ text: "1 match", dim: true }],
    sections: [{ label: "src", rows: lines("a"), keep: "head" }],
  };
  const out = compact(d, call("ok"), cfg, glyphs("unicode"));
  assert.deepEqual(out.map(plain), ["✓ Grep: TODO 1 match", "src", "a"]);
  assert.equal(out.at(0)?.at(0)?.tone, "success");
  assert.equal(out.at(1)?.at(0)?.dim, true);
});

void test("compact status tones and the none glyph set", () => {
  const d: Described = { ...described, framed: false, sections: [] };
  const tones = (["ok", "error", "running", "interrupted"] as const).map(
    (s) => compact(d, call(s), cfg, glyphs("nerd")).at(0)?.at(0)?.tone,
  );
  assert.deepEqual(tones, ["success", "error", "claude", "warning"]);
  assert.equal(
    plain(compact(d, call("ok"), cfg, glyphs("none"))[0] ?? []),
    "Bash",
  );
});

void test("cardLines golden, round border", () => {
  const c = card(described, call("ok", 1500), cfg);
  assert.deepEqual(cardLines(c, frame("round"), 30), [
    "╭─── Bash ───────────────────╮",
    "│ ls -la                     │",
    "├─── Output ─────────────────┤",
    "│ a                          │",
    "│ b                          │",
    "╰─── ⏱ 1.5s ─────────────────╯",
  ]);
});

void test("cardLines with no time draws a bare bottom edge and cuts long rows", () => {
  const d: Described = {
    ...described,
    sections: [
      { rows: lines("0123456789012345678901234567890"), keep: "head" },
    ],
  };
  assert.deepEqual(cardLines(card(d, call("ok"), cfg), frame("double"), 20), [
    "╔═══ Bash ═════════╗",
    "║ 012345678901234… ║",
    "╚══════════════════╝",
  ]);
});

void test("cardLines cuts a long label", () => {
  const d: Described = {
    ...described,
    title: [{ text: "a very long title indeed" }],
    sections: [],
  };
  const out = cardLines(card(d, call("ok"), cfg), frame("single"), 20);
  assert.deepEqual(out, ["┌─── a very long… ─┐", "└──────────────────┘"]);
});
