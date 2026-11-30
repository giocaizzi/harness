// The code frame's settings (userConfig `codeFrame`, `codeFrameWidth`, `codeFrameColor`); a wrong type or a value out of range falls
// back to the default.
const MIN = 10;
const MAX = 400;
const DEFAULT = 80;

export function codeFrameSettings(options: Readonly<Record<string, unknown>>): {
  readonly enabled: boolean;
  readonly width: number;
  readonly color: boolean;
} {
  const w = options.codeFrameWidth;
  const width =
    typeof w === "number" && Number.isFinite(w) && w >= MIN && w <= MAX
      ? Math.round(w)
      : DEFAULT;
  return {
    enabled: options.codeFrame !== false,
    width,
    color:
      typeof options.codeFrameColor === "boolean"
        ? options.codeFrameColor
        : true,
  };
}
