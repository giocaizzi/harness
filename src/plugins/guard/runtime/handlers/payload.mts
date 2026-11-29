import { slashes } from "../services/host-facts.mjs";
import { isRecord, type HookInput } from "../types.mjs";
import { join, dirname, resolve, isAbsolute, parse, sep } from "node:path";
import {
  readFileSync,
  readdirSync,
  existsSync,
  lstatSync,
  readlinkSync,
  realpathSync,
} from "node:fs";
import { units, commandWords } from "../../core/shell.mjs";
import { analysis } from "../../core/engine.mjs";
import { fileURLToPath } from "node:url";
import { editedPaths } from "../services/lint.mjs";
import type { win32 } from "node:path";

interface TaskEntry {
  args?: readonly (string | { value?: unknown })[];
  command?: string;
  id?: string;
  label?: string;
}

const quoteArg = (a: string): string =>
  /^[\w./@%+=:,~-]+$/.test(a) ? a : `'${a.replace(/'/g, "'\\''")}'`;

const taskLine = (task?: TaskEntry | null): string | null => {
  if (!task || typeof task.command !== "string") return null;
  const argStrings = task.args
    ? task.args.map((a) => {
        if (typeof a === "string") return quoteArg(a);
        if (typeof a.value === "string") return quoteArg(a.value);
        return quoteArg("");
      })
    : [];
  return [task.command, ...argStrings].join(" ");
};

export interface TaskInput {
  id?: string;
  task?: TaskEntry;
  workspaceFolder?: string;
}

function asTaskEntry(value: unknown): TaskEntry | undefined {
  if (!isRecord(value)) return undefined;
  return {
    args: Array.isArray(value.args) ? value.args : undefined,
    command: typeof value.command === "string" ? value.command : undefined,
    id: typeof value.id === "string" ? value.id : undefined,
    label: typeof value.label === "string" ? value.label : undefined,
  };
}

export function asTaskInput(value: unknown): TaskInput {
  if (!isRecord(value)) return {};
  return {
    id: typeof value.id === "string" ? value.id : undefined,
    task: asTaskEntry(value.task),
    workspaceFolder:
      typeof value.workspaceFolder === "string"
        ? value.workspaceFolder
        : undefined,
  };
}

// The command a task tool runs, or null when it cannot be read.
export function taskCommand(
  tool: string,
  t: TaskInput = {},
  cwd = ".",
): string | null {
  if (tool === "create_and_run_task") return taskLine(t.task);
  try {
    const filePath = join(t.workspaceFolder ?? cwd, ".vscode", "tasks.json");
    const text = readFileSync(filePath, "utf8");
    const cleaned = text
      .replace(/^\s*\/\/.*$|\/\*[\s\S]*?\*\//gm, "")
      .replace(/,(\s*[}\]])/g, "$1");
    const json: unknown = JSON.parse(cleaned);
    const tasks =
      isRecord(json) && Array.isArray(json.tasks)
        ? (json.tasks as TaskEntry[])
        : undefined;
    const id = t.id ?? "";
    const label = id.indexOf(": ") > 0 ? id.slice(id.indexOf(": ") + 2) : id;
    return taskLine(
      tasks?.find((x) => isRecord(x) && (x.label === label || x.label === id)),
    );
  } catch {
    return null;
  }
}

// Shell commands that only print a file.
const READERS = new Set([
  "cat",
  "head",
  "tail",
  "less",
  "more",
  "bat",
  "sed",
  "get-content",
  "gc",
  "type",
]);

// Where installed or checked-out skills live: a plugin cache or install (Claude Code, Codex, Copilot CLI), user skill
// dirs (Claude Code, opencode, Antigravity, `.agents`), pi's packages, and a checkout's `plugins/<name>/skills`.
const SKILL_ROOT =
  /(?:[\\/]\.(?:claude|codex|copilot|pi|omp|gemini)[\\/]|[\\/]\.config[\\/]opencode[\\/]|[\\/]\.agents[\\/]skills[\\/]|(?:^|[\\/])plugins[\\/](?:cache[\\/][\w.-]+[\\/])?[\w-]+[\\/](?:[\w.-]+[\\/])?skills[\\/])/;

export const bareSkill = (s: string): string => s.split(":").pop() ?? s;

// A read selector chain as OMP's `read` peels it: `:` chunks of line lists (`5`, `5-16`, `50-`, `50+10`, `-60`,
// `5-16,960-973`, a list folded over a repeated colon `1-30,:-30`), `raw` (alone, in a list or around one),
// `conflicts` and `img`, in any order (`:2-4:raw`, `:raw:2-4`).
const LINES = String.raw`(?:L?\d+(?:(?:\.\.|-)(?:L?\d+)?|\+L?\d+)?|-\d+(?:[-+]\d+)?)`;
const SELECTORS = String.raw`(?::(?:raw|conflicts|img|${LINES})(?:,(?:raw|${LINES}))*,?)*`;
const SKILL_URL = new RegExp(
  String.raw`^@?skill:\/\/([\w-]+)(?:\/SKILL\.md)?${SELECTORS}$`,
  "i",
);
const SKILL_FILE = new RegExp(
  String.raw`(?:^|[\\/])skills[\\/]([\w-]+)[\\/]SKILL\.md${SELECTORS}$`,
  "i",
);

// The skills whose SKILL.md is among `paths`: under a skill root, or OMP's `skill://<name>` (optionally `/SKILL.md`),
// either with an optional read selector chain.
export const skillsRead = (paths: readonly string[]): string[] =>
  paths.flatMap((p) => {
    const url = SKILL_URL.exec(p);
    if (url?.[1]) return [url[1]];
    if (!SKILL_ROOT.test(p)) return [];
    const match = SKILL_FILE.exec(p);
    return match?.[1] ? [match[1]] : [];
  });

// The arguments of every reader in a shell command (`cat f`, `sed -n 1,200p f`; not `sed -i`), payloads included.
export const readerArgs = (command: string): string[] =>
  units(analysis(command)).flatMap(({ cmd }) => {
    const [name, ...args] = commandWords(cmd.words).map((w) => w.val);
    const exe = (name ?? "").replace(/^.*[\\/]/, "").toLowerCase();
    const reader =
      READERS.has(exe) &&
      !args.some((a) => /^(?:-i|-[a-zA-Z]*i\b|--in-place)/.test(a));
    return reader ? args : [];
  });

export function knownSkills(
  here: string = dirname(fileURLToPath(import.meta.url)),
): Set<string> {
  const names = new Set<string>();
  const ls = (dir: string): string[] => {
    try {
      return readdirSync(dir);
    } catch {
      return [];
    }
  };
  const plugins = resolve(here, "..", "..");
  if (existsSync(join(plugins, "guard", "core"))) {
    for (const p of ls(plugins)) {
      for (const s of ls(join(plugins, p, "skills"))) {
        names.add(s);
      }
    }
    return names;
  }
  const cache = resolve(here, "..", "..", "..");
  for (const p of ls(cache)) {
    for (const v of ls(join(cache, p))) {
      for (const s of ls(join(cache, p, v, "skills"))) {
        names.add(s);
      }
    }
  }
  return names;
}

// The files an edit tool call writes, moves or deletes: editedPaths, the `Path` spelling, and the `*** Delete File:`
// and `*** Move to:` lines of an apply_patch text (the whole tool_input, `command` or `input`).
// Each with its lexical reading (`resolve`: `d/../x` is `x`) and its raw one (made absolute, nothing normalised: the
// kernel follows `d` before the `..`).
export function touchedFiles(input: HookInput): { lex: string; raw: string }[] {
  const t = input.tool_input;
  const obj = isRecord(t) ? t : {};
  const text =
    typeof t === "string"
      ? t
      : typeof obj.command === "string"
        ? obj.command
        : typeof obj.input === "string"
          ? obj.input
          : "";
  const lines = [
    ...text.matchAll(/^\*\*\* (?:Delete File|Move to): (.+)$/gm),
  ].map((m) => m[1]?.trim() ?? "");
  const base = input.cwd ?? ".";
  const absBase = isAbsolute(base) ? base : resolve(base);
  const seen = new Map<string, { lex: string; raw: string }>();
  for (const p of [
    ...editedPaths(input),
    ...(typeof obj.Path === "string" ? [obj.Path] : []),
    ...lines,
  ].filter(Boolean)) {
    const lex = resolve(base, p);
    const raw = isAbsolute(p) ? p : `${absBase}${sep}${p}`;
    seen.set(`${lex}\0${raw}`, { lex, raw });
  }
  return [...seen.values()];
}

const MAX_LINK_HOPS = 40;

// `path` with the real path of its nearest existing ancestor, as `/` segments. The path is walked as given, never
// normalised first, and each component is followed in turn, as the kernel does: a symlink is replaced by its target
// before the next `..` applies (`n -> d/../x` with `d -> a/b` is `a/x`; `d/../x` is `a/x` too), and a dangling one,
// in the last component or any other, is followed too (a write tool creates its target); null past MAX_LINK_HOPS
// links (a loop): the caller treats the path as protected. With `lexical` on win32, where a `..` in a relative link
// target may apply to the link's own directory as text, the target is normalised before it is followed.
export interface LinkEnv {
  platform: NodeJS.Platform;
  path: Pick<
    typeof win32,
    "dirname" | "isAbsolute" | "join" | "parse" | "resolve" | "sep"
  >;
  isLink: (path: string) => boolean;
  readLink: (path: string) => string;
  realPath?: (path: string) => string;
}

const linkEnv: LinkEnv = {
  platform: process.platform,
  path: { dirname, isAbsolute, join, parse, resolve, sep },
  isLink: (p) => lstatSync(p).isSymbolicLink(),
  readLink: readlinkSync,
  realPath: realpathSync.native,
};

export function realish(
  path: string,
  lexical = false,
  env: LinkEnv = linkEnv,
): string | null {
  const { dirname, isAbsolute, join, parse, resolve, sep } = env.path;
  const top = parse(path).root;
  let cur = top;
  let missing = false;
  let hops = 0;
  const split = (p: string) =>
    p.split(env.platform === "win32" ? /[\\/]/ : sep).filter(Boolean);
  const queue = split(path.slice(top.length));
  while (queue.length) {
    const comp = queue.shift() ?? "";
    if (comp === ".") continue;
    if (comp === "..") {
      cur = dirname(cur);
      continue;
    }
    const next = join(cur, comp);
    let link: string | undefined;
    if (!missing) {
      try {
        if (env.isLink(next)) link = env.readLink(next);
        else cur = next;
      } catch {
        missing = true;
      }
    }
    if (link !== undefined) {
      if (++hops > MAX_LINK_HOPS) return null;
      const target =
        lexical && env.platform === "win32" ? resolve(cur, link) : link;
      if (isAbsolute(target)) cur = parse(target).root;
      queue.unshift(
        ...split(isAbsolute(target) ? target.slice(cur.length) : target),
      );
    } else if (missing) cur = next;
  }
  // Windows may spell the same directory with a short name that is not a symlink. Canonicalize the nearest
  // existing ancestor after resolving links and `..`, keeping the missing suffix for files a write will create.
  if (env.platform === "win32" && env.realPath) {
    let ancestor = cur;
    let suffix = "";
    for (;;) {
      try {
        return slashes(join(env.realPath(ancestor), suffix));
      } catch (error) {
        if (
          !isRecord(error) ||
          (error.code !== "ENOENT" && error.code !== "ENOTDIR")
        )
          return null;
        const parent = dirname(ancestor);
        if (parent === ancestor) return null;
        suffix = join(
          ancestor.slice(parent.length).replace(/^[\\/]+/, ""),
          suffix,
        );
        ancestor = parent;
      }
    }
  }
  return slashes(cur);
}

// Every reading of an edit tool's target that counts, and any that hits denies: the lexical one (`d/../x` is `x`), and the
// real path of the raw spelling and of the lexical one (the kernel follows a link before a `..`; win32 may apply a `..`
// in a link target as text).
export function readingsOf(
  f: { lex: string; raw: string },
  env: LinkEnv = linkEnv,
): (string | null)[] {
  const out = [
    slashes(f.lex),
    realish(f.raw, false, env),
    realish(f.lex, false, env),
  ];
  if (env.platform === "win32")
    out.push(realish(f.raw, true, env), realish(f.lex, true, env));
  return [...new Set(out)];
}

// `path` relative to `dir` (both `/` separated, letter case ignored), or null when it is not inside.
export const relativeInside = (path: string, dir: string): string | null => {
  const a = path.split("/").filter(Boolean);
  const b = dir.split("/").filter(Boolean);
  return b.length <= a.length &&
    b.every((x, i) => x.toLowerCase() === (a[i] ?? "").toLowerCase())
    ? a.slice(b.length).join("/")
    : null;
};
