// The diff gutter's settings: edits drawn as OMP diff rows, and how much of a large patch they show.
export interface DiffSettings {
  readonly enabled: boolean;
  readonly hunks: number;
  readonly rows: number;
}

// A whole number in [min, max]; anything else is the default.
function count(
  value: unknown,
  min: number,
  max: number,
  fallback: number,
): number {
  return typeof value === "number" &&
    Number.isInteger(value) &&
    value >= min &&
    value <= max
    ? value
    : fallback;
}

export function diffSettings(
  options: Readonly<Record<string, unknown>>,
): DiffSettings {
  return {
    enabled:
      typeof options.diffGutter === "boolean" ? options.diffGutter : true,
    hunks: count(options.diffHunks, 1, 100, 8),
    rows: count(options.diffRows, 1, 500, 40),
  };
}
