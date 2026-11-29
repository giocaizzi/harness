import { BORDER, BOXED, FENCE, PROTECT } from "./glyphs.mjs";
import { type FeatureOptions } from "./settings.mjs";

export function kept(text: string): [string, boolean][] {
  const all = text.split("\n");
  const keep = all.map(() => false);
  let fence: string | null = null;
  let start = 0;
  let drawn = false;
  const end = (i: number): void => {
    if (drawn) keep.fill(true, start, i);
    start = i + 1;
    drawn = false;
  };
  all.forEach((l, i) => {
    const f = FENCE.exec(l)?.[1];
    if (fence || f) {
      if (fence && f === fence) fence = null;
      else if (!fence && f) fence = f;
      keep[i] = true;
      end(i);
    } else if (!l.trim()) {
      end(i);
    } else if ((BORDER.test(l) && /[-─━═]{3}/.test(l)) || BOXED.test(l)) {
      drawn = true;
    }
  });
  end(all.length);
  return all.map((l, i) => [l, keep[i] ?? false]);
}

function lines(text: string, fn: (l: string) => string): string {
  return kept(text)
    .map(([l, keep]) => (keep ? l : fn(l)))
    .join("\n");
}

export function pass(
  text: string,
  re: RegExp,
  fn: ((match: string, ...args: string[]) => string) | null,
  span?: (s: string) => string,
): string {
  return lines(text, (line) => {
    let out = "";
    let at = 0;
    for (const m of line.matchAll(PROTECT)) {
      const idx = m.index;
      const slice = line.slice(at, idx);
      out += (fn ? slice.replace(re, fn) : slice) + (span ? span(m[0]) : m[0]);
      at = idx + m[0].length;
    }
    const tail = line.slice(at);
    return out + (fn ? tail.replace(re, fn) : tail);
  });
}

export const link = (label: string, url: string): string =>
  `[${label}](${url.replace(/[()\s]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")}`)})`;
export const glyphed = (
  g: string,
  ft: FeatureOptions,
  label: string,
): string => (ft.glyph ? `${g} ${label}` : label);

export const SECRET = new RegExp(
  [
    "\\b(gh[pousr]_)[A-Za-z0-9]{20,}",
    "\\b(github_pat_)\\w{20,}",
    "\\b(sk-ant-)(?=[\\w-]*\\d)[\\w-]{16,}",
    "\\b(sk-(?:proj-)?)(?=[\\w-]*\\d)[\\w-]{20,}",
    "\\b(A(?:KIA|SIA))[0-9A-Z]{16}\\b",
    "\\b(xox[abprse]-)[\\w-]{10,}",
    "\\b(Bearer\\s+)(?=[\\w.~+/=-]*\\d)[\\w.~+/=-]{16,}",
  ].join("|"),
  "g",
);
export const KEY_BLOCK =
  /(-----BEGIN [A-Z ]*PRIVATE KEY-----)[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----)/g;
// A reply drawn while it streams ends mid-token: the full patterns above need a token's length, so the first
// characters after a recognized prefix would show until enough arrive. These match a prefix and any fragment that runs
// to the very end of the text, and only a caller that knows the text is still growing applies them.
export const SECRET_TAIL = new RegExp(
  [
    "\\b(gh[pousr]_)[A-Za-z0-9]+$",
    "\\b(github_pat_)\\w+$",
    "\\b(sk-(?:ant-|proj-)?)[\\w-]+$",
    "\\b(A(?:KIA|SIA))[0-9A-Z]+$",
    "\\b(xox[abprse]-)[\\w-]+$",
    "\\b(Bearer\\s+)[\\w.~+/=-]+$",
  ].join("|"),
);
export const KEY_TAIL =
  /(-----BEGIN [A-Z ]*PRIVATE KEY-----)(?![\s\S]*-----END [A-Z ]*PRIVATE KEY-----)[\s\S]*$/;
export const MASK = "••••••••";
