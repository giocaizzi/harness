export const FEATURES = [
    "replySecrets",
    "replyUrls",
    "replyRefs",
    "replyState",
    "replyPaths",
    "replyFileLinks",
    "replyCommits",
    "replyTimes",
    "replyStatus",
];
export const DEFAULTS = {
    glyphs: true,
    colour: true,
    ...Object.fromEntries(FEATURES.map((f) => [f, "on"])),
    editor: "vscode",
    editorUrl: "",
    timeFormat: "both",
};
function featureOption(raw, plain, canColour, glyphs, colour) {
    const mode = raw === true ? "on" : raw === false ? "off" : raw;
    if (mode === "off")
        return null;
    return {
        glyph: !plain && glyphs !== false && mode !== "no-glyph" && mode !== "plain",
        colour: canColour &&
            !plain &&
            colour !== false &&
            mode !== "no-colour" &&
            mode !== "plain",
    };
}
export function settings(options = {}, env = {}, canColour = true) {
    const o = {
        ...DEFAULTS,
        ...Object.fromEntries(Object.entries(options).filter(([, v]) => v !== undefined && v !== null)),
    };
    const plain = Boolean(env.NO_COLOR);
    const glyphs = o.glyphs;
    const colour = o.colour;
    const f = {
        replySecrets: featureOption(o.replySecrets, plain, canColour, glyphs, colour),
        replyUrls: featureOption(o.replyUrls, plain, canColour, glyphs, colour),
        replyRefs: featureOption(o.replyRefs, plain, canColour, glyphs, colour),
        replyState: featureOption(o.replyState, plain, canColour, glyphs, colour),
        replyPaths: featureOption(o.replyPaths, plain, canColour, glyphs, colour),
        replyFileLinks: featureOption(o.replyFileLinks, plain, canColour, glyphs, colour),
        replyCommits: featureOption(o.replyCommits, plain, canColour, glyphs, colour),
        replyTimes: featureOption(o.replyTimes, plain, canColour, glyphs, colour),
        replyStatus: featureOption(o.replyStatus, plain, canColour, glyphs, colour),
    };
    return {
        glyphs: o.glyphs !== false,
        colour: o.colour !== false,
        refColour: o.replyRefColour !== false,
        editor: typeof o.editor === "string" ? o.editor : "vscode",
        editorUrl: typeof o.editorUrl === "string" ? o.editorUrl : "",
        timeFormat: typeof o.timeFormat === "string" ? o.timeFormat : "both",
        f,
    };
}
