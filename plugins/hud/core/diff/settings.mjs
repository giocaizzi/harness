// A whole number in [min, max]; anything else is the default.
function count(value, min, max, fallback) {
    return typeof value === "number" &&
        Number.isInteger(value) &&
        value >= min &&
        value <= max
        ? value
        : fallback;
}
export function diffSettings(options) {
    return {
        enabled: typeof options.diffGutter === "boolean" ? options.diffGutter : true,
        hunks: count(options.diffHunks, 1, 100, 8),
        rows: count(options.diffRows, 1, 500, 40),
    };
}
