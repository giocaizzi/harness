// The per-tool headers feature's settings: `toolHeaders` (default on), `toolCommandMeta` (Bash command annotations,
// default on), `toolOutputColor` (a card's tool output keeps its SGR colours: `on`, the default, maps 256-colour and
// truecolor foregrounds to the nearest of the 16 ANSI colours; `full` keeps them exact; `off` draws plain output; the
// booleans of hud 0.18 read as `on` and `off`) and `toolPathStyle` (repo: `<repo> › path` and `~/path`; relative: the
// path relative to the session's directory, as before). A value of the wrong type falls back to its default.
import type { OutputPalette } from "../look/sgr.mjs";

export type PathStyle = "repo" | "relative";

export interface HeaderSettings {
  readonly enabled: boolean;
  readonly commandMeta: boolean;
  readonly pathStyle: PathStyle;
  /** The palette tool output keeps, or false for plain output. */
  readonly outputColor: OutputPalette | false;
}

const bool = (v: unknown, fallback: boolean): boolean =>
  typeof v === "boolean" ? v : fallback;

const outputColor = (v: unknown): OutputPalette | false =>
  v === false || v === "off" ? false : v === "full" ? "full" : "ansi16";

export function headerSettings(
  options: Readonly<Record<string, unknown>>,
): HeaderSettings {
  return {
    enabled: bool(options.toolHeaders, true),
    commandMeta: bool(options.toolCommandMeta, true),
    pathStyle: options.toolPathStyle === "relative" ? "relative" : "repo",
    outputColor: outputColor(options.toolOutputColor),
  };
}
