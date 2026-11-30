const bool = (v, fallback) => typeof v === "boolean" ? v : fallback;
export function headerSettings(options) {
    return {
        enabled: bool(options.toolHeaders, true),
        commandMeta: bool(options.toolCommandMeta, true),
        pathStyle: options.toolPathStyle === "relative" ? "relative" : "repo",
        outputColor: bool(options.toolOutputColor, true),
    };
}
