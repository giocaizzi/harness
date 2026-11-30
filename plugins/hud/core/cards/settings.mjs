// The tool cards feature's settings: whether cards draw, their border, how many body rows they keep and whether a
// card is filled, whether a failed card keeps a neutral frame (`neutral`) or takes the error tone (`state`, as before),
// and whether the bottom edge shows a call's timeout after its time, and whether the card takes the OMP palette (`colors`). A value of the wrong type or out of range falls back to its default.
const BORDERS = ["round", "single", "bold", "double"];
function bool(v, fallback) {
    return typeof v === "boolean" ? v : fallback;
}
function border(v) {
    return BORDERS.find((b) => b === v) ?? "round";
}
function rowCount(v) {
    return typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= 200
        ? v
        : 20;
}
export function cardSettings(options) {
    return {
        enabled: bool(options.toolCards, true),
        border: border(options.toolCardBorder),
        rows: rowCount(options.toolCardRows),
        fill: bool(options.toolCardFill, true),
        failFrame: options.toolCardFailFrame === "state" ? "state" : "neutral",
        timeout: bool(options.toolCardTimeout, true),
        colors: bool(options.toolCardColors, true),
    };
}
