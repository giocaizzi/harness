// The per-tool headers feature's settings: `toolHeaders` (default on), `toolCommandMeta` (Bash command annotations,
// default on) and `toolOutputColor` (a card's tool output keeps its SGR colours, default on) and `toolPathStyle` (repo: `<repo> › path` and `~/path`; relative: the path relative to the session's
// directory, as before). A value of the wrong type falls back to its default.
export type PathStyle = "repo" | "relative";

export interface HeaderSettings {
  readonly enabled: boolean;
  readonly commandMeta: boolean;
  readonly pathStyle: PathStyle;
  readonly outputColor: boolean;
}

const bool = (v: unknown, fallback: boolean): boolean =>
  typeof v === "boolean" ? v : fallback;

export function headerSettings(
  options: Readonly<Record<string, unknown>>,
): HeaderSettings {
  return {
    enabled: bool(options.toolHeaders, true),
    commandMeta: bool(options.toolCommandMeta, true),
    pathStyle: options.toolPathStyle === "relative" ? "relative" : "repo",
    outputColor: bool(options.toolOutputColor, true),
  };
}
