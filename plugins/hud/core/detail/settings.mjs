const LEVELS = ["grouped", "detailed", "concise", "hidden"];
export function parseLevel(value) {
    return LEVELS.find((l) => l === value) ?? null;
}
export function detailSettings(options) {
    return { level: parseLevel(options.toolDetail) ?? "detailed" };
}
// Whether tool cards draw at this level: only with `toolCards` on, and never at `grouped`, which leaves every tool
// row and group to the engine.
export const cardsDrawn = (level, toolCards) => toolCards && level !== "grouped";
// Whether the tool detail feature passes a row on untouched (the engine's, or the cards').
export const passesRows = (level) => level === "grouped" || level === "detailed";
