const bool = (v, fallback) => typeof v === "boolean" ? v : fallback;
const outputColor = (v) => v === false || v === "off" ? false : v === "full" ? "full" : "ansi16";
export function headerSettings(options) {
    return {
        enabled: bool(options.toolHeaders, true),
        commandMeta: bool(options.toolCommandMeta, true),
        pathStyle: options.toolPathStyle === "relative" ? "relative" : "repo",
        outputColor: outputColor(options.toolOutputColor),
    };
}
