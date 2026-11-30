// The reply's markdown styling switches (userConfig `markdown`, `markdownColors`): `colors` tints bold and italic text
// and link labels.
export function markdownSettings(options: Readonly<Record<string, unknown>>): {
  readonly enabled: boolean;
  readonly colors: boolean;
} {
  return {
    enabled: options.markdown !== false,
    colors:
      typeof options.markdownColors === "boolean"
        ? options.markdownColors
        : true,
  };
}
