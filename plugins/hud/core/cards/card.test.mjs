import assert from "node:assert/strict";
import { test } from "node:test";
import { glyphs } from "../look/glyphs.mjs";
import { plain } from "../look/text.mjs";
import { cellWidth } from "../markup.mjs";
import { card, cardLines, cardRows, collapse, compact, frame, limitText, } from "./card.mjs";
const cfg = {
    enabled: true,
    border: "round",
    rows: 3,
    fill: true,
    failFrame: "neutral",
    timeout: true,
    colors: false,
};
const call = (status, elapsedMs = null, input = {}) => ({
    tool: "Bash",
    input,
    output: undefined,
    status,
    elapsedMs,
    startedAt: null,
});
const lines = (...texts) => texts.map((text) => [{ text }]);
const described = {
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
    const table = [
        ["error", "subtle", "memoryBackgroundColor"],
        ["interrupted", "subtle", "memoryBackgroundColor"],
        ["running", "claude", "userMessageBackground"],
        ["ok", "subtle", "bashMessageBackgroundColor"],
    ];
    for (const [status, tone, fill] of table) {
        const c = card(described, call(status), cfg);
        assert.equal(c.tone, tone);
        assert.equal(c.fill, fill);
    }
    assert.equal(card(described, call("ok"), { ...cfg, fill: false }).fill, undefined);
});
void test("card top joins title and stats, bottom is the elapsed time", () => {
    const d = {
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
    assert.equal(plain(card(described, call("running", 2500), cfg).bottom), "⏱ 2.5s");
});
void test("card collapses its sections and keeps their labels", () => {
    const d = {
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
    const d = {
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
    const d = { ...described, framed: false, sections: [] };
    const tones = ["ok", "error", "running", "interrupted"].map((s) => compact(d, call(s), cfg, glyphs("nerd")).at(0)?.at(0)?.tone);
    assert.deepEqual(tones, ["success", "error", "claude", "warning"]);
    assert.equal(plain(compact(d, call("ok"), cfg, glyphs("none"))[0] ?? []), "Bash");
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
    const d = {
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
    const d = {
        ...described,
        title: [{ text: "a very long title indeed" }],
        sections: [],
    };
    const out = cardLines(card(d, call("ok"), cfg), frame("single"), 20);
    assert.deepEqual(out, ["┌─── a very long… ─┐", "└──────────────────┘"]);
});
const BORDERS = ["round", "single", "bold", "double"];
const WIDTHS = [20, 40, 80, 150];
const wideCard = (label, longRow) => ({
    framed: true,
    title: [{ text: label, bold: true }],
    intent: "search",
    stats: [],
    sections: [
        { rows: lines("🔍 find 日本語 here", longRow), keep: "head" },
        { label: "Out 🔍 日本", rows: lines("日本語🔍", "plain"), keep: "head" },
    ],
});
for (const border of BORDERS) {
    for (const size of WIDTHS) {
        void test(`cardLines ${border} at ${String(size)}: exact width and frame glyphs`, () => {
            const f = frame(border);
            const rows = cardLines(card(wideCard("🔍 日本語 title", "x".repeat(300)), call("ok", 1500), cfg), f, size);
            for (const row of rows)
                assert.equal(cellWidth(row), size, row);
            const [top, ...rest] = rows;
            const bottom = rest.pop() ?? "";
            assert.ok(top?.startsWith(f.tl) && top.endsWith(f.tr));
            assert.ok(bottom.startsWith(f.bl) && bottom.endsWith(f.br));
            for (const row of rest) {
                if (row.startsWith(f.lt))
                    assert.ok(row.endsWith(f.rt), row);
                else
                    assert.ok(row.startsWith(`${f.v} `) && row.endsWith(` ${f.v}`), row);
            }
            assert.ok(rest.some((r) => r.startsWith(f.lt)));
        });
        void test(`cardLines ${border} at ${String(size)}: a long label is cut and keeps the corners`, () => {
            const f = frame(border);
            const label = "日本語🔍 ".repeat(60);
            const [top] = cardLines(card(wideCard(label, "x"), call("ok"), cfg), f, size);
            assert.equal(cellWidth(top ?? ""), size);
            assert.ok(top?.startsWith(f.tl) && top.endsWith(f.tr));
            assert.match(top ?? "", new RegExp(`… ${f.h}+${f.tr}$`, "u"));
        });
    }
}
void test("cardLines golden for a Bash-like card at 20", () => {
    const d = {
        framed: true,
        title: [{ text: "Bash", bold: true }],
        intent: "list",
        stats: [],
        sections: [
            { rows: lines("ls -la /very/long/path"), keep: "head" },
            { label: "Output", rows: lines("日本 🔍", "ok"), keep: "tail" },
        ],
    };
    assert.deepEqual(cardLines(card(d, call("ok", 2000), cfg), frame("bold"), 20), [
        "┏━━━ Bash ━━━━━━━━━┓",
        "┃ ls -la /very/lo… ┃",
        "┣━━━ Output ━━━━━━━┫",
        "┃ 日本 🔍          ┃",
        "┃ ok               ┃",
        "┗━━━ ⏱ 2.0s ━━━━━━━┛",
    ]);
});
void test("cardRows keeps the label's tones and draws edges in the card's tone", () => {
    const d = {
        ...described,
        title: [{ text: "Bash", bold: true, tone: "claude" }],
    };
    const state = { ...cfg, failFrame: "state" };
    const rows = cardRows(card(d, call("error"), state), frame("round"), 30);
    const top = rows[0] ?? [];
    assert.equal(plain(top).length, 30);
    assert.deepEqual(top[1], { text: "Bash", bold: true, tone: "claude" });
    assert.equal(top[0]?.tone, "error");
});
const uni = glyphs("unicode");
void test("a neutral failed card keeps the ok tone and opens with the status mark", () => {
    const e = card(described, call("error"), cfg, uni);
    assert.equal(e.tone, "subtle");
    assert.equal(plain(e.top), "✗ Bash");
    assert.deepEqual(e.top.at(0), { text: "✗", tone: "error" });
    const i = card(described, call("interrupted"), cfg, uni);
    assert.equal(i.tone, "subtle");
    assert.equal(i.top.at(0)?.tone, "warning");
    assert.equal(i.top.at(0)?.text, uni.status("interrupted"));
});
void test("no mark without glyphs, or on ok and running", () => {
    assert.equal(plain(card(described, call("error"), cfg).top), "Bash");
    for (const s of ["ok", "running"])
        assert.equal(plain(card(described, call(s), cfg, uni).top), "Bash");
});
void test("failFrame state keeps the error tone and no mark", () => {
    const state = { ...cfg, failFrame: "state" };
    const e = card(described, call("error"), state, uni);
    assert.equal(e.tone, "error");
    assert.equal(plain(e.top), "Bash");
    assert.equal(card(described, call("interrupted"), state, uni).tone, "warning");
});
void test("limitText: minutes, seconds, else a duration", () => {
    assert.equal(limitText(120000), "2m");
    assert.equal(limitText(45000), "45s");
    assert.equal(limitText(90500), "1m 31s");
});
void test("the bottom edge shows elapsed over the timeout", () => {
    const withTimeout = call("ok", 4200, { timeout: 120000 });
    assert.equal(plain(card(described, withTimeout, cfg).bottom), "⏱ 4.2s/2m");
    assert.equal(plain(card(described, withTimeout, { ...cfg, timeout: false }).bottom), "⏱ 4.2s");
    assert.equal(plain(card(described, call("ok", 4200), cfg).bottom), "⏱ 4.2s");
    for (const t of [0, -5, "9", null])
        assert.equal(plain(card(described, call("ok", 4200, { timeout: t }), cfg).bottom), "⏱ 4.2s");
    assert.equal(plain(card(described, call("ok", null, { timeout: 1000 }), cfg).bottom), "");
    assert.equal(card(described, withTimeout, cfg).bottom.length, 1);
});
void test("only a Bash timeout is shown: another tool's may not be milliseconds", () => {
    const mcp = { ...call("ok", 4200, { timeout: 30 }), tool: "mcp__srv__fetch" };
    assert.equal(plain(card(described, mcp, cfg).bottom), "⏱ 4.2s");
});
for (const size of [80, 150]) {
    void test(`golden: a failed neutral card with a timeout at ${String(size)}`, () => {
        const c = card(described, call("error", 4200, { timeout: 120000 }), cfg, uni);
        const rows = cardLines(c, frame("round"), size);
        for (const row of rows)
            assert.equal(cellWidth(row), size, row);
        assert.equal(rows[0], `╭─── ✗ Bash ${"─".repeat(size - 13)}╮`);
        assert.equal(rows.at(-1), `╰─── ⏱ 4.2s/2m ${"─".repeat(size - 16)}╯`);
    });
}
void test("a shrinkable title path keeps its file name", () => {
    const d = {
        ...described,
        title: [
            { text: "Edit: " },
            { text: "app › src/plugins/hud/core/cards/", dim: true, shrink: true },
            { text: "card.mts" },
        ],
    };
    const [top] = cardLines(card(d, call("ok"), cfg), frame("round"), 40);
    assert.equal(cellWidth(top ?? ""), 40);
    assert.match(top ?? "", /card\.mts ─+╮$/u);
});
void test("the none glyph set marks a failed card with a word, so it shows with no fill", () => {
    const bare = { ...cfg, fill: false };
    const none = glyphs("none");
    const e = card(described, call("error"), bare, none);
    assert.equal(plain(e.top), "failed Bash");
    assert.deepEqual(e.top.at(0), { text: "failed", tone: "error" });
    const i = card(described, call("interrupted"), bare, none);
    assert.equal(plain(i.top), "interrupted Bash");
    assert.equal(i.top.at(0)?.tone, "warning");
    assert.equal(plain(card(described, call("ok"), bare, none).top), "Bash");
});
const palette = { ...cfg, colors: true };
const outDescribed = {
    framed: true,
    title: [
        { text: "Bash", bold: true },
        { text: "raw", fg: "#010203" },
        { text: "x", tone: "error" },
    ],
    intent: "list",
    stats: [{ text: "+1", dim: true }],
    sections: [
        { rows: lines("ls"), keep: "head" },
        {
            label: "Output",
            rows: [
                [
                    { text: "a" },
                    { text: "b", tone: "error" },
                    { text: "c", fg: "#090909" },
                    { text: "d", dim: true },
                ],
            ],
            keep: "tail",
        },
    ],
};
void test("colors on: inactive frame, userMessageBackgroundHover running fill, and the other fills unchanged", () => {
    const table = [
        ["error", "inactive", "memoryBackgroundColor"],
        ["interrupted", "inactive", "memoryBackgroundColor"],
        ["running", "claude", "userMessageBackgroundHover"],
        ["ok", "inactive", "bashMessageBackgroundColor"],
    ];
    for (const [status, tone, fill] of table) {
        const c = card(described, call(status), palette);
        assert.equal(c.tone, tone);
        assert.equal(c.fill, fill);
    }
    // a real failure keeps the error frame
    assert.equal(card(described, call("error"), { ...palette, failFrame: "state" }).tone, "error");
});
void test("colors on: the title is claude, but tones, raw colours, stats and the mark are left alone", () => {
    const g = glyphs("unicode");
    const c = card(outDescribed, call("error"), palette, g);
    const top = c.top;
    const by = (t) => top.find((s) => s.text === t);
    assert.equal(by("Bash")?.tone, "claude");
    assert.equal(by("raw")?.tone, undefined);
    assert.equal(by("raw")?.fg, "#010203");
    assert.equal(by("x")?.tone, "error");
    assert.equal(by("+1")?.tone, undefined);
    assert.equal(top[0]?.tone, "error");
});
void test("colors off: the title, labels and output are untoned", () => {
    const c = card(outDescribed, call("ok"), cfg);
    assert.equal(c.top[0]?.tone, undefined);
    assert.equal(c.labelTone, undefined);
    assert.equal(c.sections[1]?.rows[0]?.[0]?.tone, undefined);
    const rows = cardRows(c, frame("round"), 30);
    assert.ok(rows.flat().every((s) => s.text !== "Output" || !s.tone));
});
void test("colors on: labelled output is inactive, unlabelled rows are not, tones and fg stay", () => {
    const c = card(outDescribed, call("ok"), palette);
    const row = c.sections[1]?.rows[0] ?? [];
    assert.deepEqual(row.map((s) => s.tone), ["inactive", "error", undefined, "inactive"]);
    assert.equal(row[3]?.dim, true);
    assert.equal(c.sections[0]?.rows[0]?.[0]?.tone, undefined);
});
void test("colors on: the collapse marker is inactive", () => {
    const d = {
        ...outDescribed,
        sections: [
            { label: "Output", rows: lines("1", "2", "3", "4"), keep: "tail" },
        ],
    };
    const c = card(d, call("ok"), palette);
    assert.equal(c.sections[0]?.rows[0]?.[0]?.tone, "inactive");
});
void test("colors on: the section label is permission, and survives a spread card", () => {
    const c = card(outDescribed, call("ok"), palette);
    const spread = { ...c, sections: [...c.sections] };
    const rows = cardRows(spread, frame("round"), 30);
    const label = rows.flat().find((s) => s.text === "Output");
    assert.equal(label?.tone, "permission");
});
void test("compact is unchanged by colors", () => {
    const g = glyphs("unicode");
    assert.deepEqual(compact(outDescribed, call("ok"), palette, g), compact(outDescribed, call("ok"), cfg, g));
});
