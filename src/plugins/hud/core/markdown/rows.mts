// The reply's markdown drawn the OMP way: headings, list items, quotes and rules in the theme's accent colours,
// inline code in `suggestion` with `colors`, `success` without. Pure: it takes markup's element builders and draws one source line per call (tables and
// fences are markup's and the adapter's).
import { inline } from "../markup.mjs";
import type { ElementBuilders, InlineLook } from "../markup.mjs";
import type { Tone } from "../look/types.mjs";

type Props = Record<string, unknown>;

const HEADING = /^ {0,3}(#{1,6})\s+(.*)$/;
const ITEM = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
const QUOTE = /^\s*>\s?(.*)$/;
const RULE = /^ {0,3}([-*_])(?:\s*\1){2,}\s*$/;

const RULE_MAX = 80;
const CODE: Props = { color: "success" satisfies Tone };
const PLAIN: InlineLook = { code: CODE };
// With `colors`: bold and italic in `remember`, link labels in `permission`, inline code in `suggestion`: OMP draws
// inline code in its accent blue, and hud's theme gives `suggestion` that blue (another theme, its own suggestion colour).
const COLORED: InlineLook = {
  code: { color: "suggestion" satisfies Tone },
  strong: { color: "remember" satisfies Tone },
  link: { color: "permission" satisfies Tone },
};

// A hanging row: a marker, then the text in a column of its own, so a wrapped line stays under the text.
const hanging = (
  el: ElementBuilders,
  marker: unknown,
  text: unknown[],
): unknown =>
  el.Box({
    flexDirection: "row",
    children: [
      marker,
      el.Box({
        flexDirection: "column",
        flexShrink: 1,
        children: [el.Text({ children: text })],
      }),
    ],
  });

// One line to a drawn row; nesting depends on the lines before it, so a look lives for one reply.
export function markdownRows(
  el: ElementBuilders,
  columns: number,
  colors = false,
): (line: string) => unknown {
  // The source indents of the list levels seen in the list being drawn.
  let levels: number[] = [];
  const inl = (s: string, base: Props = {}): unknown[] =>
    inline(s, el, base, colors ? COLORED : PLAIN);

  return (line) => {
    const h = HEADING.exec(line);
    if (h?.[1] !== undefined && h[2] !== undefined) {
      levels = [];
      const n = h[1].length;
      const base: Props =
        n === 1
          ? { bold: true, underline: true, color: "remember" satisfies Tone }
          : n === 2
            ? { bold: true, color: "warning" satisfies Tone }
            : { bold: true, color: "suggestion" satisfies Tone };
      return el.Text({
        ...base,
        children: inl(n >= 3 ? `${h[1]} ${h[2]}` : h[2], base),
      });
    }

    if (RULE.test(line)) {
      levels = [];
      const n = Math.max(1, Math.min(RULE_MAX, (columns || RULE_MAX + 2) - 2));
      return el.Text({
        color: "planMode" satisfies Tone,
        children: ["─".repeat(n)],
      });
    }

    const li = ITEM.exec(line);
    if (li?.[1] !== undefined && li[2] !== undefined && li[3] !== undefined) {
      const indent = li[1].replace(/\t/g, "  ").length;
      while (levels.length && (levels[levels.length - 1] ?? 0) > indent)
        levels.pop();
      if (levels[levels.length - 1] !== indent) levels.push(indent);
      const marker = /\d/.test(li[2]) ? li[2] : "-";
      return hanging(
        el,
        el.Text({
          color: "planMode" satisfies Tone,
          children: [`${"  ".repeat(levels.length - 1)}${marker} `],
        }),
        inl(li[3]),
      );
    }

    const q = QUOTE.exec(line);
    if (q?.[1] !== undefined) {
      levels = [];
      const base: Props = { italic: true, color: "remember" satisfies Tone };
      return el.Box({
        flexDirection: "row",
        children: [
          el.Text({ color: "remember" satisfies Tone, children: ["│ "] }),
          el.Box({
            flexDirection: "column",
            flexShrink: 1,
            children: [el.Text({ ...base, children: inl(q[1], base) })],
          }),
        ],
      });
    }

    levels = [];
    return el.Text({ children: inl(line) });
  };
}
