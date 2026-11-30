export function parseLevel(value) {
    return value === "detailed" || value === "concise" || value === "hidden"
        ? value
        : null;
}
export function detailSettings(options) {
    return { level: parseLevel(options.toolDetail) ?? "detailed" };
}
