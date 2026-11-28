import { type FeatureOptions, type SettingsOutput } from "./settings.mjs";
import { GLYPH, fileGlyph } from "./glyphs.mjs";
import { link, pass } from "./scan.mjs";
import { PATH } from "./work-items.mjs";
import type { Facts, RewriteContext } from "../types.mjs";
import { mark, escapeMd as esc } from "../markup.mjs";

const slash = (p: string): string => p.replace(/\\/g, "/");
const parent = (p: string): string =>
  p.slice(0, p.lastIndexOf("/")) || (p.startsWith("/") ? "/" : p);
const isAbs = (p: string): boolean => /^(\/|[A-Za-z]:\/)/.test(p);
const base = (p: string): string => p.slice(p.lastIndexOf("/") + 1);

export function resolvePath(
  p: string,
  { cwd, home }: { cwd?: string; home?: string },
): string {
  let s = slash(p);
  if (s.startsWith("~/")) s = `${slash(home ?? "")}${s.slice(1)}`;
  else if (!isAbs(s)) s = `${slash(cwd ?? "")}/${s}`;
  const drive = /^[A-Za-z]:/.exec(s)?.[0] ?? "";
  const out: string[] = [];
  for (const seg of s.slice(drive.length).split("/")) {
    if (seg === "..") out.pop();
    else if (seg && seg !== ".") out.push(seg);
  }
  return `${drive}/${out.join("/")}`;
}

function rootOf(abs: string, facts: Facts): string | null | undefined {
  const dirs: string[] = [];
  for (let d = parent(abs); ; d = parent(d)) {
    dirs.push(d);
    if (parent(d) === d || /^[A-Za-z]:$/.test(d)) break;
  }
  const dot = dirs.map((d) => facts.stat(`${d === "/" ? "" : d}/.git`));
  for (let i = 0; i < dirs.length; i++) {
    if (dot[i] === undefined) return undefined;
    if (dot[i]) return dirs[i] ?? null;
  }
  return null;
}

export function shortPath(
  abs: string,
  root: string | null,
  home?: string,
): { prefix: string; name: string } {
  if (root) {
    const wt = /^(.*)\/\.claude\/worktrees\/([^/]+)$/.exec(root);
    const repo = wt ? `${base(wt[1] ?? "")}[${wt[2] ?? ""}]` : base(root);
    const rel = abs.slice(root.length + 1);
    return {
      prefix: `${repo} › ${rel.includes("/") ? `${parent(rel)}/` : ""}`,
      name: base(rel),
    };
  }
  const h = slash(home ?? "").replace(/\/$/, "");
  const shown =
    h && abs.toLowerCase().startsWith(`${h.toLowerCase()}/`)
      ? `~${abs.slice(h.length)}`
      : abs;
  return {
    prefix: shown.includes("/")
      ? shown.slice(0, shown.lastIndexOf("/") + 1)
      : "",
    name: base(shown),
  };
}

export const EDITORS: Record<string, string> = {
  vscode: "vscode://file{path}:{line}:{col}",
  cursor: "cursor://file{path}:{line}:{col}",
  zed: "zed://file{path}:{line}:{col}",
  idea: "idea://open?file={path}&line={line}&column={col}",
  sublime: "subl://open?url=file://{path}&line={line}&column={col}",
  file: "file://{path}",
};

export function editorUrl(
  abs: string,
  line?: string | number | null,
  col?: string | number | null,
  {
    editor = "vscode",
    editorUrl: custom = "",
  }: { editor?: string; editorUrl?: string } = {},
): string {
  const tpl =
    editor === "custom" && custom
      ? custom
      : (EDITORS[editor] ?? EDITORS.vscode ?? "");
  const path = encodeURI(abs.startsWith("/") ? abs : `/${abs}`);
  return tpl
    .replaceAll("{path}", path)
    .replaceAll("{line}", String(line ?? 1))
    .replaceAll("{col}", String(col ?? 1));
}

function formatPathToken(
  all: string,
  raw: string | undefined,
  line: string | undefined,
  col: string | undefined,
  o: SettingsOutput,
  facts: Facts,
  ctx: RewriteContext,
  ft: FeatureOptions,
  fp: FeatureOptions | null,
  fl: FeatureOptions | null,
): string {
  if (!all || !raw) return "";
  const dots = /\.+$/.exec(raw)?.[0] ?? "";
  const p = raw.slice(0, raw.length - dots.length);
  if (!p || (dots && line)) return all;
  const tail = all.slice(raw.length);
  const abs = resolvePath(p, ctx);
  const absolute = isAbs(slash(p)) || p.startsWith("~");
  const kind = facts.stat(abs);
  const root = fp && absolute ? rootOf(abs, facts) : null;
  if (!kind || root === undefined) return all;
  const shown =
    fp && absolute
      ? shortPath(abs, root, ctx.home)
      : {
          prefix: p.slice(
            0,
            Math.max(p.lastIndexOf("/"), p.lastIndexOf("\\")) + 1,
          ),
          name: base(slash(p)),
        };
  const g = line ? GLYPH.editor : fileGlyph(shown.name, kind);
  const label =
    (ft.glyph ? `${g} ` : "") +
    mark("dim", esc(shown.prefix), ft.colour) +
    mark("name", esc(shown.name), ft.colour) +
    (tail ? mark("line", tail, ft.colour) : "");
  if (!fl) return label + dots;
  const url =
    kind === "dir"
      ? `file://${encodeURI(abs.startsWith("/") ? abs : `/${abs}`)}`
      : editorUrl(abs, line, col, o);
  return link(label, url) + dots;
}

export function rewritePaths(
  text: string,
  o: SettingsOutput,
  facts: Facts,
  ctx: RewriteContext,
): string {
  const [fp, fl] = [o.f.replyPaths, o.f.replyFileLinks];
  if (!fp && !fl) return text;
  const ft = {
    glyph: Boolean(fp?.glyph ?? fl?.glyph),
    colour: Boolean(fp?.colour ?? fl?.colour),
  };
  return pass(text, PATH, (all, raw, line, col) =>
    formatPathToken(all, raw, line, col, o, facts, ctx, ft, fp, fl),
  );
}

export const paths = rewritePaths;

export const SHA =
  /(?<![\w#/@.:-])(?=[0-9a-f]{0,39}[a-f])(?=[0-9a-f]{0,39}\d)[0-9a-f]{7,40}(?![\w-])/g;
