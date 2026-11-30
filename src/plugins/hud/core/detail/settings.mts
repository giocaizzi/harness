// The tool detail setting: how much of each tool call the transcript shows.
export type Level = "detailed" | "concise" | "hidden";

export function parseLevel(value: unknown): Level | null {
  return value === "detailed" || value === "concise" || value === "hidden"
    ? value
    : null;
}

export function detailSettings(options: Readonly<Record<string, unknown>>): {
  readonly level: Level;
} {
  return { level: parseLevel(options.toolDetail) ?? "detailed" };
}
