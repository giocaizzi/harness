import { ICON } from "../format/display.mjs";
import { KIND } from "../forge/links.mjs";

export interface GlyphMap {
  dir: string;
  file: string;
  editor: string;
  commit: string;
  lock: string;
  clock: string;
  github: string;
  gitlab: string;
  azure: string;
  globe: string;
  [key: string]: string;
}

export const GLYPH: GlyphMap = {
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

const EXT: Record<string, string> = {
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

export function fileGlyph(name: string, kind?: string | null): string {
  return kind === "dir"
    ? GLYPH.dir
    : (EXT[/\.([^.]+)$/.exec(name)?.[1]?.toLowerCase() ?? ""] ?? GLYPH.file);
}

export const STATE: Record<string, Record<string, string>> = {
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
export const PROTECT =
  /(`+)[^`]*?\1|\[(?:\\.|[^\]\\\n])*\]\([^)\n]*\)|<[a-z][\w+.-]*:[^>\n]*>|\b[a-z][\w+.-]*:\/\/[^\s)>]+|\uFDD0[^\uFDD2]*\uFDD2/g;
export const BORDER = /^\s*[+┌├└╭╰┏┣┗╔╠╚╒╞╘][-─━═=+┬┼┴┐┤┘╮╯┓┫┛╗╣╝╤╪╧┳╋┻╦╬╩ ]*$/;
export const BOXED = /^\s*[│┃║]/;
