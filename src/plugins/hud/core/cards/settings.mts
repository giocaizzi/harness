// The tool cards feature's settings: whether cards draw, their border, how many body rows they keep and whether a
// card is filled. A value of the wrong type or out of range falls back to its default.

export type Border = "round" | "single" | "bold" | "double";

export interface CardSettings {
  readonly enabled: boolean;
  readonly border: Border;
  readonly rows: number;
  readonly fill: boolean;
}

const BORDERS: readonly Border[] = ["round", "single", "bold", "double"];

function bool(v: unknown, fallback: boolean): boolean {
  return typeof v === "boolean" ? v : fallback;
}

function border(v: unknown): Border {
  return BORDERS.find((b) => b === v) ?? "round";
}

function rowCount(v: unknown): number {
  return typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= 200
    ? v
    : 20;
}

export function cardSettings(
  options: Readonly<Record<string, unknown>>,
): CardSettings {
  return {
    enabled: bool(options.toolCards, true),
    border: border(options.toolCardBorder),
    rows: rowCount(options.toolCardRows),
    fill: bool(options.toolCardFill, true),
  };
}
