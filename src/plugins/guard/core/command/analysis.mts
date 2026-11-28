import { defined } from "./util.mjs";
import { SIMPLE_QUOTED } from "./segments.mjs";
import type {
  ShellAnalysis,
  ExecutableOptions,
  ExecutionContext,
  Pipeline,
  PipelineContext,
  ScannedCommand,
} from "../types.mjs";
import { analyze, commandWords } from "../shell.mjs";

// Rules match what a command would run, not text it carries: quoted strings (commit messages, echo, grep patterns)
// and heredoc bodies are blanked. What runs although it is written as data (a shell's -c string, eval, ssh's remote
// command, docker exec, a heredoc or echo piped into a shell, $(…) even inside double quotes) is read again by
// core/shell.mjs and added, one line per level. `remote: false` leaves out what runs on another host or in a
// container; `injected: false` leaves out a $(…) whose output only becomes a variable's value (`T="$(…)" cmd`).
// A command the guard cannot read (an encoded PowerShell command, base64 decoded into a shell) adds OPAQUE.
export const HEREDOC =
  /(<<-?\s*(['"]?)(\w+)\2[^\n]*)\n[\s\S]*?\n[ \t]*\3[ \t]*(?=\n|$)/g;
export const OPAQUE = "<guard:opaque>";
const cache = new Map<string, ShellAnalysis>();
export function analysis(command: string): ShellAnalysis {
  if (!cache.has(command)) {
    if (cache.size > 200) cache.clear();
    cache.set(command, analyze(command));
  }
  return cache.get(command) ?? analyze(command);
}
const levelCode = (a: ShellAnalysis) =>
  a.commands
    .map(
      (c, i) =>
        `${i && c.sep ? (c.sep === "\n" ? "\n" : ` ${c.sep} `) : ""}${c.code.trim()}`,
    )
    .join("");
function levels(
  a: ShellAnalysis,
  opts: ExecutableOptions,
  ctx: ExecutionContext = { remote: false, injected: false },
) {
  const out = [levelCode(a)];
  for (const c of a.commands)
    for (const p of c.payloads) {
      const sub = {
        remote: ctx.remote || Boolean(p.remote),
        injected: ctx.injected || Boolean(p.injected),
      };
      if ((sub.remote && !opts.remote) || (sub.injected && !opts.injected))
        continue;
      out.push(...levels(p.analysis, opts, sub));
    }
  return out;
}
export function executable(
  command: string,
  { remote = true, injected = true }: ExecutableOptions = {},
): string {
  const a = analysis(command);
  return [
    ...levels(a, { remote, injected }),
    ...(a.opaque ? [OPAQUE] : []),
  ].join("\n");
}

// Git's global options sit between `git` and the subcommand (`git -C dir`, `-c k=v`, `--git-dir=…`, `--no-pager`) and
// would hide it from every `git <subcommand>` rule, so rules match with them removed; `gitDirs` keeps the `-C` dirs.
const GIT_VAL = String.raw`(?:"(?:[^"\\]|\\.)*"|'[^']*'|[^\s;&|"'])+`;
const GIT_GLOBALS = String.raw`(?<![\w./:@-])git((?:\s+(?:(?:-C|-c|--git-dir|--work-tree|--namespace|--config-env|--attr-source)(?:=|\s+)${GIT_VAL}|-[\w-]+(?:=${GIT_VAL})?))+)(?=\s+[^\s-])`;
export const gitPlain = (code: string): string =>
  code.replace(new RegExp(GIT_GLOBALS, "g"), "git");
export const gitDirs = (seg: string) =>
  [
    ...(new RegExp(GIT_GLOBALS).exec(seg)?.[1] ?? "").matchAll(
      /(?:^|\s)-C\s+(\S+)/g,
    ),
  ].map((m) => defined(m[1]));
// What rules match: the executable text with git's global options removed. A double-quoted word holding only a
// variable or a plain word (`"$TOKEN"`, `".env"`) is that word, so a rule can see it (SIMPLE_QUOTED, below).
export const matchable = (command: string, opts?: ExecutableOptions) =>
  gitPlain(executable(command.replace(SIMPLE_QUOTED, "$1"), opts));

// Every pipeline of a command at every level, with its code and its text as written: { code, raw, depth,
// siblings, host, top }, where `siblings` counts the commands at its level and `top` those of the whole command.
const KEYWORD = /^(?:do|done|then|fi|else|esac|\{|\})?$/;
export function pipelines(
  command: string,
  { injected = true }: ExecutableOptions = {},
) {
  const a = analysis(command.replace(SIMPLE_QUOTED, "$1"));
  const count = (level: ShellAnalysis) =>
    level.commands.filter((c) => !KEYWORD.test(c.code.trim())).length;
  const top = count(a);
  const out: Pipeline[] = [];
  const walk = (level: ShellAnalysis, ctx: PipelineContext): void => {
    const siblings = count(level);
    let pipe: ScannedCommand[] = [];
    const groups: ScannedCommand[][] = [];
    for (const c of level.commands) {
      if (pipe.length && c.sep !== "|" && c.sep !== "|&") {
        groups.push(pipe);
        pipe = [];
      }
      pipe.push(c);
    }
    if (pipe.length) groups.push(pipe);
    for (const p of groups) {
      const parts = p.map((c) => ({
        code: gitPlain(c.code.trim()),
        vals: commandWords(c.words).map((w) => w.val),
      }));
      out.push({
        code: parts.map((x) => x.code).join(" | "),
        raw: p.map((c) => c.raw).join(" | "),
        parts,
        depth: ctx.depth,
        siblings,
        host: ctx.host,
        top,
      });
      for (const c of p)
        for (const pl of c.payloads) {
          if (pl.injected && !injected) continue;
          walk(pl.analysis, {
            depth: ctx.depth + 1,
            host: pl.host ?? ctx.host,
          });
        }
    }
  };
  walk(a, { depth: 0, host: undefined });
  return out;
}
