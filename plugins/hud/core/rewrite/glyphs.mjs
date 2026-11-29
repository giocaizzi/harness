import { ICON } from "../format/display.mjs";
import { KIND } from "../forge/links.mjs";
export const GLYPH = {
    dir: "",
    file: "",
    editor: "",
    commit: "",
    lock: "",
    clock: "",
    github: "",
    gitlab: "",
    azure: "",
    globe: "",
};
const EXT = {
    ts: "",
    tsx: "",
    js: "",
    mjs: "",
    cjs: "",
    jsx: "",
    py: "",
    md: "",
    json: "",
    sh: "",
    bash: "",
    zsh: "",
    ps1: "",
    go: "",
    rs: "",
    rb: "",
    java: "",
    html: "",
    css: "",
    yml: "",
    yaml: "",
    toml: "",
    sql: "",
    lock: "",
};
export function fileGlyph(name, kind) {
    return kind === "dir"
        ? GLYPH.dir
        : (EXT[/\.([^.]+)$/.exec(name)?.[1]?.toLowerCase() ?? ""] ?? GLYPH.file);
}
export const STATE = {
    issue: { open: "", closed: "", completed: "", not_planned: "" },
    pr: {
        open: ICON.pr ?? "",
        merged: ICON.merged ?? "",
        closed: "",
        draft: "",
    },
    workitem: { open: KIND.workitem.icon, closed: "" },
};
export const FENCE = /^ {0,3}(```|~~~)/;
export const PROTECT = /(`+)[^`]*?\1|\[(?:\\.|[^\]\\\n])*\]\([^)\n]*\)|<[a-z][\w+.-]*:[^>\n]*>|\b[a-z][\w+.-]*:\/\/[^\s)>]+|\uFDD0[^\uFDD2]*\uFDD2/g;
export const BORDER = /^\s*[+┌├└╭╰┏┣┗╔╠╚╒╞╘][-─━═=+┬┼┴┐┤┘╮╯┓┫┛╗╣╝╤╪╧┳╋┻╦╬╩ ]*$/;
export const BOXED = /^\s*[│┃║]/;
