// The tool detail setting: how much of each tool call the transcript shows. grouped: the engine's own rows, its
// consecutive calls collapsed into one group row, with no cards; detailed: cards (or the engine's rows, unfolded);
// concise: one row per call; hidden: failed calls only.
export type Level = "grouped" | "detailed" | "concise" | "hidden";

const LEVELS: readonly Level[] = ["grouped", "detailed", "concise", "hidden"];

export function parseLevel(value: unknown): Level | null {
  return LEVELS.find((l) => l === value) ?? null;
}

export function detailSettings(options: Readonly<Record<string, unknown>>): {
  readonly level: Level;
} {
  return { level: parseLevel(options.toolDetail) ?? "detailed" };
}

// Whether tool cards draw at this level: only with `toolCards` on, and never at `grouped`, which leaves every tool
// row and group to the engine.
export const cardsDrawn = (level: Level, toolCards: boolean): boolean =>
  toolCards && level !== "grouped";

// Whether the tool detail feature passes a row on untouched (the engine's, or the cards').
export const passesRows = (level: Level): boolean =>
  level === "grouped" || level === "detailed";
