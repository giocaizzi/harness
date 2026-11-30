// The per-tool headers feature's setting: `toolHeaders` (default on).
export function headerSettings(options: Readonly<Record<string, unknown>>): {
  readonly enabled: boolean;
} {
  const value = options.toolHeaders;
  return { enabled: typeof value === "boolean" ? value : true };
}
