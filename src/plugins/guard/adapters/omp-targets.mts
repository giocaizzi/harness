// The files an OMP write-tier tool call can touch, spelled as OMP resolves them. Gate-only: nothing here is handed
// back to the tool. Each reading is a superset of what the host acts on: a spelling two host code paths read
// differently yields both readings, so a target the tool writes is never left out.

import { lstat, readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, parse, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const TAG = /#[0-9a-fA-F]{4}$/u;
const PILCROW = "\u00b6";
const LEADING_PILCROWS = new RegExp(`^${PILCROW}+`, "u");
const UNICODE_SPACES = /[\u00A0\u2000-\u200A\u202F\u205F\u3000]/gu;
// `scheme://`, a host internal URL (`local://`, `vault://`): not a working-tree path. `file://` is a path.
const URL_SCHEME = /^([A-Za-z][\w+.-]*):\/\//u;
// A file label OMP reads before a path, letter case ignored: apply_patch's `*** Add/Update/Delete File:` and
// `*** Move to:`, and sloppy's `*** Edit File[:] path [all]` with its aliases `*** Begin Edit File:`,
// `*** Begin File:`, `*** Input - File:` and `*** Patch File:`.
const PATCH_LABEL =
  /^\s*\*\*\*[ \t]*(?:(?:add|update|delete|patch|edit|begin(?:[ \t]+edit)?)[ \t]+file|input[ \t]*-[ \t]*file|move[ \t]+to)(?=[\s:]|$)[ \t]*:?[ \t]*/iu;

// A quoted path: JSON (sloppy's `*** Edit File: "a b.ts"`), else one pair of quotes dropped.
const dequote = (s: string): string => {
  if (s.startsWith('"')) {
    try {
      const parsed: unknown = JSON.parse(s);
      if (typeof parsed === "string") return parsed;
    } catch {
      // not JSON: the plain unquote below
    }
  }
  return unquote(s);
};

const strings = (v: unknown): string[] =>
  (Array.isArray(v) ? (v as unknown[]) : [v]).filter(
    (p): p is string => typeof p === "string" && p.length > 0,
  );

const unquote = (s: string): string => {
  const first = s[0];
  return s.length >= 2 &&
    (first === '"' || first === "'") &&
    first === s[s.length - 1]
    ? s.slice(1, -1)
    : s;
};

// A `[path#TAG]` wrapper on a `write` or `edit` path argument, unwrapped as OMP does.
const unwrapHeader = (raw: string): string => {
  const trimmed = raw.trimEnd();
  if (!trimmed.startsWith("[") || !trimmed.endsWith("]")) return raw;
  const inner = trimmed.slice(1, -1).replace(TAG, "");
  return inner || raw;
};

// The readings of one header body, file label row or MV destination: the `#TAG` and one pair of quotes dropped, in
// either order, and any file label; with a trailing ` all` (sloppy's every-match flag) or an unknown `#…` suffix
// (OMP's placeholder tags) also the path before it.
const headerReadings = (raw: string): string[] => {
  const bare = unquote(raw.trim().replace(TAG, "")).replace(TAG, "");
  const label = PATCH_LABEL.exec(bare);
  const rest = label ? bare.slice(label[0].length).trim() : bare.trim();
  const out = new Set<string>();
  for (const p of [rest, rest.replace(/[ \t]+all$/iu, "")]) {
    const path = dequote(p.trim());
    if (!path) continue;
    out.add(path);
    const hash = path.lastIndexOf("#");
    if (hash > 0) out.add(path.slice(0, hash));
  }
  return [...out];
};

// Every file a textual edit input names, whatever the edit mode: hashline `[path#TAG]` headers (each `[` on the row
// may open the header, so an envelope marker bracketed in front of it never hides it) and legacy `¶path#TAG`
// headers, each `MV` destination, every file label row of apply_patch and sloppy patches (PATCH_LABEL), and the
// `# path` sections of a magic edit outside code fences.
export function editInputTargets(input: string): string[] {
  const out: string[] = [];
  const text = input.startsWith("\ufeff") ? input.slice(1) : input;
  let fenced = false;
  for (const line of text.replace(/\r\n/gu, "\n").split("\n")) {
    const row = line.trim();
    if (row.startsWith("[") && row.endsWith("]")) {
      for (let i = row.indexOf("["); i >= 0; i = row.indexOf("[", i + 1)) {
        out.push(...headerReadings(row.slice(i + 1, -1)));
      }
    } else if (row.startsWith(PILCROW)) {
      out.push(...headerReadings(row.replace(LEADING_PILCROWS, "")));
    }
    const mv = /^MV[ \t:]+(.+)$/iu.exec(row);
    if (mv?.[1]) out.push(...headerReadings(mv[1]));
    if (PATCH_LABEL.test(row)) out.push(...headerReadings(row));
    const magic = fenced ? null : /^# +(\S.*?)\s*$/u.exec(line);
    if (magic?.[1]) out.push(magic[1]);
    if (/^\s*```/u.test(line)) fenced = !fenced;
  }
  return out;
}

const percentDecode = (s: string): string => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};

const tilde = (p: string, home: string): string => {
  if (p === "~") return home;
  if (p.startsWith("~/") || p.startsWith("~\\")) return home + p.slice(1);
  return p.startsWith("~") ? join(home, p.slice(1)) : p;
};

// Where a call's paths resolve: the session's working directory, and the roots of its `local://` sandbox when the
// host exposes them (`ctx.sessionManager.getArtifactsDir`); without them a `local://` target cannot be named.
export interface HostScope {
  cwd: string;
  localRoots?: readonly string[];
}

// The files a call can write, and whether that list is the whole set. `complete: false` is a target the host
// resolves in a way no reading here can prove (a namespace URL, an unbounded walk): a protected run denies it.
export interface Targets {
  complete: boolean;
  paths: string[];
}

// Host URL schemes whose writes reach no file, from the host's scheme specs: read-only schemes (no `write` spec,
// so the router refuses every write) and the handler-owned `coordination` and `reply` writes (`agent://` peer
// messages, `out://` replies). `proc://<id>/kill` only cancels a job. Every other scheme (`cfg://`, `conflict://`,
// `vault://`, `ssh://`, `proc://` stdin, a scheme a host registers at runtime) writes where only the host knows.
const NO_FILE_WRITES = new Set([
  "agent",
  "attachment",
  "help",
  "history",
  "issue",
  "mcp",
  "memory",
  "mr",
  "omp",
  "out",
  "pr",
  "rule",
  "security",
  "skill",
]);

// The path inside the `local://` sandbox a `local://x` (or its `local:/x` alias) names, or undefined.
const localPath = (url: string): string | undefined => {
  const m = /^local:\/\/?(?!\/)(.*)$/iu.exec(url);
  return m ? percentDecode((m[1] ?? "").replace(/[?#].*$/u, "")) : undefined;
};

// The files a write to the host URL `url` lands in.
const urlTargets = (url: string, scope: HostScope): Targets => {
  const local = localPath(url);
  if (local !== undefined)
    return scope.localRoots
      ? {
          complete: true,
          paths: scope.localRoots.flatMap((r) =>
            withColonBases(join(r, local)),
          ),
        }
      : { complete: false, paths: [] };
  const [, scheme = "", rest = ""] = /^([^:]+):\/\/(.*)$/u.exec(url) ?? [];
  const name = scheme.toLowerCase();
  const kill =
    name === "proc" && rest.replace(/[?#].*$/u, "").endsWith("/kill");
  return { complete: NO_FILE_WRITES.has(name) || kill, paths: [] };
};

const merge = (into: Targets, from: Targets): void => {
  into.complete &&= from.complete;
  into.paths.push(...from.paths);
};

// Each filesystem spelling OMP may resolve `raw` to: its stray leading `:` and `@` dropped, `file://` URLs decoded
// (both the URL parse of `write` and the percent-decode of `edit`), `~` expanded, Unicode spaces made plain, and a
// bare `/` the workspace root. The literal spelling is kept too. A host URL, whole or after a `<file>:` prefix
// (`a.ts:conflict://1`), is resolved by its scheme.
export function hostReadings(raw: string, scope: HostScope): Targets {
  const out: Targets = { complete: true, paths: [raw] };
  for (let i = raw.indexOf(":"); i > 0; i = raw.indexOf(":", i + 1)) {
    const tail = raw.slice(i + 1);
    if (URL_SCHEME.test(tail)) merge(out, urlTargets(tail, scope));
  }
  const home = homedir();
  let p = unwrapHeader(raw);
  if (/^:(?=[/\\~]|\.\.?[/\\]|[A-Za-z]:)/u.test(p)) p = p.slice(1);
  if (p.startsWith("@")) {
    const rest = p.slice(1);
    if (
      /^[/\\]|^~$|^~[/\\]|^[A-Za-z]:/u.test(rest) ||
      URL_SCHEME.test(rest) ||
      localPath(rest) !== undefined
    )
      p = rest;
  }
  p = p.replace(UNICODE_SPACES, " ");
  const scheme = URL_SCHEME.exec(p)?.[1]?.toLowerCase();
  if (
    localPath(p) !== undefined ||
    (scheme !== undefined && scheme !== "file" && scheme.length > 1)
  ) {
    merge(out, urlTargets(p, scope));
    return out;
  }
  const spellings = [p];
  if (scheme === "file") {
    spellings.push(percentDecode(p.slice(7)));
    try {
      spellings.push(fileURLToPath(p));
    } catch {
      // not a local file URL for this platform: the decoded spelling stands
    }
  }
  if (process.platform === "win32")
    spellings.push(...spellings.map((s) => s.replace(/^\\\\\?\\/u, "")));
  for (const s of spellings) {
    const expanded = tilde(s, home);
    out.paths.push(
      /^\/+$/u.test(expanded)
        ? scope.cwd
        : isAbsolute(expanded)
          ? expanded
          : resolve(scope.cwd, expanded),
    );
  }
  return out;
}

// `path` and the file each trailing `:…` names when it is a selector, an archive member or a SQLite table
// (`a.zip:dir/x`, `app.db:users`, `notes.md:raw`): the file before the colon is what gets written.
const withColonBases = (path: string): string[] => {
  const out = [path];
  const start = /^[A-Za-z]:/u.test(path) ? 2 : 0;
  for (let i = path.indexOf(":", start); i > 0; i = path.indexOf(":", i + 1)) {
    out.push(path.slice(0, i));
  }
  return out;
};

// The files a `write`, `tts` or `edit` names, each in every host reading.
export function writeTargets(
  raws: readonly string[],
  scope: HostScope,
): Targets {
  const out: Targets = { complete: true, paths: [] };
  for (const raw of raws) {
    const r = hostReadings(raw, scope);
    out.complete &&= r.complete;
    out.paths.push(...r.paths.flatMap(withColonBases));
  }
  out.paths = [...new Set(out.paths)];
  return out;
}

// Every target an `edit` call names, in any edit mode (replace, patch with `edits[].rename`, apply_patch, hashline,
// sloppy, magic), plus the targets OMP derived itself (`paths`, `_path`).
export function editTargets(
  t: Record<string, unknown>,
  scope: HostScope,
): Targets {
  const edits = Array.isArray(t.edits) ? (t.edits as unknown[]) : [];
  const renames = edits.flatMap((e) =>
    e && typeof e === "object" && "rename" in e ? strings(e.rename) : [],
  );
  return writeTargets(
    [
      ...strings(t.path),
      ...strings(t.paths),
      ...strings(t._path),
      ...strings(t.file_path),
      ...strings(t.filePath),
      ...renames,
      ...strings(t.input).flatMap(editInputTargets),
      ...strings(t._input).flatMap(editInputTargets),
    ],
    scope,
  );
}

const GLOB_CHARS = /[*?[{]/u;

// A glob as a matcher of `/`-separated relative paths: `**`, `*`, `?`, `[...]` and `{a,b}`, letter case ignored.
const globRegExp = (glob: string): RegExp => {
  let src = "";
  let depth = 0;
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i] ?? "";
    if (c === "*") {
      if (glob[i + 1] === "*") {
        const slash = glob[i + 2] === "/";
        src += slash ? "(?:.*/)?" : ".*";
        i += slash ? 2 : 1;
      } else src += "[^/]*";
    } else if (c === "?") src += "[^/]";
    else if (c === "[") {
      const end = glob.indexOf("]", i + 2);
      if (end < 0) src += "\\[";
      else {
        const body = glob.slice(i + 1, end).replace(/\\/gu, "\\\\");
        src += `[${body.startsWith("!") ? `^${body.slice(1)}` : body}]`;
        i = end;
      }
    } else if (c === "{") {
      depth++;
      src += "(?:";
    } else if (c === "}" && depth > 0) {
      depth--;
      src += ")";
    } else if (c === "," && depth > 0) src += "|";
    else if (c === "\\" && i + 1 < glob.length) {
      src += `\\${glob[i + 1] ?? ""}`;
      i++;
    } else src += c.replace(/[.+^$()|\]\\/]/gu, "\\$&");
  }
  src += ")".repeat(depth);
  return new RegExp(`^${src}$`, "iu");
};

// How many entries the walks of one call may visit. Past it, or at a filesystem root or the home directory, the
// target set is reported as unresolved and a protected run denies the call instead of guessing.
const AST_EDIT_WALK_LIMIT = 20_000;

interface Walk {
  files: Set<string>;
  limit: number;
  resolved: boolean;
  visited: number;
}

// The files under `root` OMP's ast_edit walk can rewrite: hidden files included, `.git` skipped, `node_modules` only
// when the glob names it, links not followed (the link itself is a target). `match` tests a path relative to `root`;
// a matched directory includes everything below it. Ignore files are not honoured: more files are checked, never fewer.
const walk = async (
  root: string,
  match: ((rel: string) => boolean) | undefined,
  nodeModules: boolean,
  acc: Walk,
): Promise<void> => {
  if (root === parse(root).root || resolve(root) === homedir()) {
    acc.resolved = false;
    return;
  }
  const stack: [string, string, boolean][] = [[root, "", match === undefined]];
  for (let next = stack.pop(); next && acc.resolved; next = stack.pop()) {
    const [dir, rel, all] = next;
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      if (++acc.visited > acc.limit) {
        acc.resolved = false;
        return;
      }
      if (e.name === ".git" || (e.name === "node_modules" && !nodeModules))
        continue;
      const childRel = rel ? `${rel}/${e.name}` : e.name;
      const hit = all || match === undefined || match(childRel);
      if (e.isDirectory()) stack.push([join(dir, e.name), childRel, hit]);
      else if (hit) acc.files.add(join(dir, e.name));
    }
  }
};

// The parts of one ast_edit `paths` entry: the whole entry and each part of a `;`, `,` or whitespace list outside
// braces (OMP splits a flattened list when its parts exist), outer double quotes dropped.
const entryParts = (entry: string): string[] => {
  const whole = unquote(entry.trim());
  const parts = [whole];
  let depth = 0;
  let start = 0;
  for (let i = 0; i <= whole.length; i++) {
    const c = whole[i];
    if (c === "\\") {
      i++;
      continue;
    }
    if (c === "{") depth++;
    else if (c === "}" && depth > 0) depth--;
    else if (c === undefined || (depth === 0 && /[,;\s]/u.test(c))) {
      const part = unquote(whole.slice(start, i).trim());
      if (part && part !== whole) parts.push(part);
      start = i + 1;
    }
  }
  return parts;
};

const kind = async (p: string): Promise<"dir" | "other" | "none"> => {
  try {
    return (await stat(p)).isDirectory() ? "dir" : "other";
  } catch {
    try {
      await lstat(p);
      return "other";
    } catch {
      return "none";
    }
  }
};

// A glob's matcher of walk-relative paths: a slashless glob matches any one segment, one with a slash any leading
// run of segments (so a matched directory takes everything below it).
const globMatch = (glob: string, bare: boolean): ((rel: string) => boolean) => {
  const re = globRegExp(glob);
  return (rel) => {
    const parts = rel.split("/");
    return bare
      ? parts.some((s) => re.test(s))
      : parts.some((_, i) => re.test(parts.slice(0, i + 1).join("/")));
  };
};

// Where one glob entry is walked: the directories before its first glob segment (in a `local://` URL, under each
// sandbox root), the glob itself, and whether it is slashless (matching any one segment, as OMP's walk does).
const globRoots = (
  raw: string,
  scope: HostScope,
): { bare: boolean; glob: string; roots: string[] } => {
  const unaliased = raw.startsWith("@") ? raw.slice(1) : raw;
  const local = localPath(unaliased);
  const spelled = (local ?? raw).replace(/\\/gu, "/");
  const segments = spelled.split("/");
  const first = segments.findIndex((s) => GLOB_CHARS.test(s));
  const base = segments.slice(0, first).join("/");
  const glob = segments.slice(first).join("/");
  const roots =
    local !== undefined
      ? (scope.localRoots ?? []).map((r) => join(r, base))
      : base
        ? hostReadings(base, scope).paths.filter((r) => isAbsolute(r))
        : [scope.cwd];
  return { bare: local === undefined && !spelled.includes("/"), glob, roots };
};

// Every file an `ast_edit` call can rewrite: each `paths` entry (a file, a directory, a glob, or a list of them;
// none at all reads as the workspace) resolved as OMP resolves it, and each directory or glob walked for the files
// it matches. `complete` is false when a walk could not be finished (past `limit` entries, a filesystem root) or
// an entry is a URL whose files the host alone resolves.
export async function astEditTargets(
  t: Record<string, unknown>,
  scope: HostScope,
  limit = AST_EDIT_WALK_LIMIT,
): Promise<Targets> {
  const entries = [...strings(t.paths), ...strings(t.path)];
  const acc: Walk = { files: new Set(), limit, resolved: true, visited: 0 };
  const literal = new Set<string>();
  for (const entry of entries.length > 0 ? entries : ["."]) {
    for (const part of entryParts(entry)) {
      for (const raw of withColonBases(part)) {
        const readings = hostReadings(raw, scope);
        acc.resolved &&= readings.complete;
        let exists = false;
        for (const reading of new Set(readings.paths)) {
          literal.add(reading);
          if (!isAbsolute(reading)) continue;
          const found = await kind(reading);
          if (found === "dir") await walk(reading, undefined, false, acc);
          exists ||= found !== "none";
        }
        // an existing literal wins over glob interpretation (`app/[id]/page.tsx`), as in OMP
        if (exists || !GLOB_CHARS.test(raw)) continue;
        const { bare, glob, roots } = globRoots(raw, scope);
        const match = globMatch(glob, bare);
        for (const root of roots) {
          if ((await kind(root)) === "dir")
            await walk(root, match, glob.includes("node_modules"), acc);
        }
      }
    }
  }
  return { complete: acc.resolved, paths: [...literal, ...acc.files] };
}
