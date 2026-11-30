import assert from "node:assert/strict";
import { test } from "node:test";
import { mark, toTree } from "../markup.mjs";
import type { ElementBuilders } from "../markup.mjs";
import { markdownRows } from "./rows.mjs";

interface Node {
  type: string;
  props: Record<string, unknown>;
  children?: unknown[];
}

const el: ElementBuilders = Object.fromEntries(
  ["Box", "Text", "Link", "Markdown"].map((type) => [
    type,
    ({ children, ...props }: Record<string, unknown>): Node => ({
      type,
      props,
      children: children as unknown[],
    }),
  ]),
) as unknown as ElementBuilders;

// A node as text, each styled Text written `{tone b i u|text}`.
const show = (n: unknown): string => {
  if (typeof n === "string") return n;
  const node = n as Node;
  const inner = (node.children ?? []).map(show);
  if (node.type === "Text") {
    const p = node.props;
    const style = [
      typeof p.color === "string" ? p.color : "",
      p.bold ? "b" : "",
      p.italic ? "i" : "",
      p.underline ? "u" : "",
    ]
      .filter(Boolean)
      .join(" ");
    return style ? `{${style}|${inner.join("")}}` : inner.join("");
  }
  return node.props.flexDirection === "column"
    ? inner.join("\n")
    : inner.join("");
};

const row = markdownRows(el, 40);

void test("headings: H1 underlined, H2 coloured, H3 keeps its hashes", () => {
  assert.equal(show(row("# Summary")), "{remember b u|Summary}");
  assert.equal(show(row("## Steps done")), "{warning b|Steps done}");
  assert.equal(show(row("### Notes")), "{suggestion b|### Notes}");
  assert.equal(show(row("###### Deep")), "{suggestion b|###### Deep}");
});

void test("list items: markers in planMode, nesting by source indent", () => {
  assert.equal(show(row("- one")), "{planMode|- }one");
  assert.equal(show(row("* star")), "{planMode|- }star");
  assert.equal(show(row("1. first")), "{planMode|1. }first");
  assert.equal(show(row("  - child")), "{planMode|  - }child");
  assert.equal(show(row("    - grandchild")), "{planMode|    - }grandchild");
  // A 4-space source indent is one level, not two.
  const fresh = markdownRows(el, 40);
  fresh("- a");
  assert.equal(show(fresh("    - b")), "{planMode|  - }b");
  assert.equal(show(fresh("  2) c")), "{planMode|  2) }c");
  assert.equal(show(fresh("- d")), "{planMode|- }d");
});

void test("a list item is a marker beside a shrinkable column, so wrapping hangs under the text", () => {
  const item = row("- a long item") as Node;
  assert.equal(item.type, "Box");
  assert.equal(item.props.flexDirection, "row");
  const [marker, body] = item.children as Node[];
  assert.equal(marker?.type, "Text");
  assert.equal(body?.type, "Box");
  assert.equal(body.props.flexDirection, "column");
  assert.equal(body.props.flexShrink, 1);
});

void test("quotes: bar and italic text in remember", () => {
  assert.equal(
    show(row("> No check was run")),
    "{remember|│ }{remember i|No check was run}",
  );
  assert.equal(show(row(">tight")), "{remember|│ }{remember i|tight}");
});

void test("rules: planMode dashes, at most 80 cells and two short of the width", () => {
  assert.equal(show(row("---")), `{planMode|${"─".repeat(38)}}`);
  assert.equal(show(row("* * *")), `{planMode|${"─".repeat(38)}}`);
  assert.equal(
    show(markdownRows(el, 200)("___")),
    `{planMode|${"─".repeat(80)}}`,
  );
  assert.equal(
    show(markdownRows(el, 0)("***")),
    `{planMode|${"─".repeat(80)}}`,
  );
});

void test("paragraphs and inline spans; inline code is success", () => {
  assert.equal(show(row("plain text")), "plain text");
  assert.equal(show(row("run `ls -la` now")), "run {success|ls -la} now");
  assert.equal(show(row("- use `x`")), "{planMode|- }use {success|x}");
  assert.equal(
    show(row("## the `y` **bold**")),
    "{warning b|the {success|y} {warning b|bold}}",
  );
});

void test("a marked span inside a heading keeps its own style", () => {
  const out = show(row(`## ${mark("ok", "✓ passed")} done`));
  assert.equal(out, "{warning b|{success b|✓ passed} done}");
});

void test("toTree with a look draws every line outside tables and fences", () => {
  const look = { row: markdownRows(el, 40) };
  const t = toTree("# Hi\n\n- a\n- b", el, { look }) as Node;
  assert.equal(
    show(t),
    "  {remember b u|Hi}\n \n{planMode|- }a\n{planMode|- }b",
  );
});

void test("colors: bold and italic are remember, link labels permission; off draws them plain", () => {
  const on = markdownRows(el, 40, true);
  const off = markdownRows(el, 40);
  const src = "a **b** and *c* [d](https://x.io)";
  assert.equal(
    show(on(src)),
    "a {remember b|b} and {remember i|c} {permission|d}".replace(
      "{permission|d}",
      "{permission|d}",
    ),
  );
  assert.equal(show(off(src)), "a {b|b} and {i|c} d");
});

void test("colors: a heading or quote keeps its own colour", () => {
  const on = markdownRows(el, 40, true);
  assert.equal(show(on("## x **y**")), "{warning b|x {warning b|y}}");
  assert.equal(
    show(on("> a **b**")),
    "{remember|│ }{remember i|a {remember b i|b}}",
  );
});

void test("colors: inline code is permission, as Claude Code draws it; off keeps success", () => {
  assert.equal(
    show(markdownRows(el, 40, true)("run `ls` now")),
    "run {permission|ls} now",
  );
  assert.equal(
    show(markdownRows(el, 40, false)("run `ls` now")),
    "run {success|ls} now",
  );
});
