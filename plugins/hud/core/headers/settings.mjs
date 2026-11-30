// The per-tool headers feature's setting: `toolHeaders` (default on).
export function headerSettings(options) {
    const value = options.toolHeaders;
    return { enabled: typeof value === "boolean" ? value : true };
}
