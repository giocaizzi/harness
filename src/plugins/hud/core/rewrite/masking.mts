import { type FeatureOptions } from "./settings.mjs";
import {
  KEY_BLOCK,
  KEY_TAIL,
  MASK,
  SECRET,
  SECRET_TAIL,
  glyphed,
  pass,
} from "./scan.mjs";
import { GLYPH } from "./glyphs.mjs";
import { mark } from "../markup.mjs";

function secretPrefix(groups: unknown[]): string {
  for (const x of groups) {
    if (typeof x === "string") return x;
  }
  return "";
}

export function rewriteSecrets(
  text: string,
  ft: FeatureOptions,
  streaming = false,
): string {
  const styled = pass(
    text,
    SECRET,
    (_all, ...g) =>
      mark("secret", glyphed(GLYPH.lock, ft, secretPrefix(g)), ft.colour) +
      mark("dim", MASK, ft.colour),
  );
  const out = styled
    .replace(SECRET, (_all, ...g) => secretPrefix(g) + MASK)
    .replace(KEY_BLOCK, `$1\n${MASK}\n$2`);
  return streaming
    ? out
        .replace(KEY_TAIL, `$1\n${MASK}`)
        .replace(SECRET_TAIL, (_all, ...g) => secretPrefix(g) + MASK)
    : out;
}

export const secrets = rewriteSecrets;
