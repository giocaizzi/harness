import { type FeatureOptions } from "./settings.mjs";
import { KEY_BLOCK, MASK, SECRET, glyphed, pass } from "./scan.mjs";
import { GLYPH } from "./glyphs.mjs";
import { mark } from "../markup.mjs";

function secretPrefix(groups: unknown[]): string {
  for (const x of groups) {
    if (typeof x === "string") return x;
  }
  return "";
}

export function rewriteSecrets(text: string, ft: FeatureOptions): string {
  const styled = pass(
    text,
    SECRET,
    (_all, ...g) =>
      mark("secret", glyphed(GLYPH.lock, ft, secretPrefix(g)), ft.colour) +
      mark("dim", MASK, ft.colour),
  );
  return styled
    .replace(SECRET, (_all, ...g) => secretPrefix(g) + MASK)
    .replace(KEY_BLOCK, `$1\n${MASK}\n$2`);
}

export const secrets = rewriteSecrets;
