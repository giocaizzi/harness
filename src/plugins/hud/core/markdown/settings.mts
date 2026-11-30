// The reply's markdown styling switch (userConfig `markdown`).
export function markdownSettings(options: Readonly<Record<string, unknown>>): {
  readonly enabled: boolean;
} {
  return { enabled: options.markdown !== false };
}
