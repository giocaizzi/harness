// Hand-made forge waits, read from the shared shell reader (pure: no I/O): the AST's loops and the commands the
// reader scans (`analysis`), with each command's `sh -c`, `eval`, `pwsh -Command`, `watch` and `$( … )` payloads
// folded in. Only a command word counts: `echo gh pr view 5` and `echo sleep 30` run neither, and quotes, paths and
// wrappers (`env`, `timeout`, `nohup`, …) are resolved by the reader.
// Fail open: a command over CAP characters, one the reader cannot parse and any error are no wait.
// Known limit: PowerShell loops (`foreach`, `while`, `for`, `do … until`), which the bash parser cannot read, are
// taken to run from their keyword to the end of the command (the closing brace is not looked for).
import { analysis } from "../command/analysis.mjs";
import { parseShell } from "../shell/parse.mjs";
import { commandWords, wrapped } from "../shell/wrappers.mjs";
import { forEachChild, type SyntaxNode } from "../vendor/unbash/parser.mjs";
import type { ShellAnalysis, ShellWord } from "../types.mjs";

export const CAP = 64 * 1024;

const base = (w: string) => w.slice(w.lastIndexOf("/") + 1).toLowerCase();

// A forge read: `gh pr view|checks|status`, `gh run view|list`, `gh api` on pulls, actions/runs, check-runs,
// commits/<x>/status, or graphql unless the call holds a mutation (a write, quoted or not) or reads its query from a
// file (`query=@q.graphql`, `--input`), which may be one.
function isRead(words: string[]): boolean {
  // gh's repo flag may come before the subcommand: `gh -R o/r pr view 5`, `gh --repo=o/r pr view 5`.
  let k = 0;
  while (words[k]?.startsWith("-"))
    k += words[k] === "-R" || words[k] === "--repo" ? 2 : 1;
  const [a, b, ...more] = words.slice(k);
  if (a === "pr") return b === "view" || b === "checks" || b === "status";
  if (a === "run") return b === "view" || b === "list";
  if (a !== "api") return false;
  const all = [b ?? "", ...more].join(" ");
  return (
    /\b(?:pulls|actions\/runs|check-runs)\b|commits\/[^\s/]+\/status\b/.test(
      all,
    ) ||
    (/\bgraphql\b/.test(all) &&
      !/mutation|\bquery=@|(?:^|\s)--input\b/i.test(all))
  );
}

const SLEEPS = new Set(["sleep", "start-sleep"]);
const LOOPS = new Set(["While", "For", "Select", "ArithmeticFor"]);
const PS_LOOPS = new Set(["foreach", "while", "for", "do", "until"]);
// PowerShell's pipeline loop: `1..10 | ForEach-Object { … }`, its block read as a command of its own.
const PS_EACH = new Set(["foreach-object", "%"]);
const MAX_DEPTH = 3;

// A sleep of 10 seconds or more: `10`, `10s`, `1m`, `0.5h`, `1d` (what `sleepRead` waits for; a loop needs no length).
const LONG_SLEEP =
  /^(?:\d{2,}(?:\.\d+)?[smhd]?|[1-9](?:\.\d+)?[mhd]|0?\.[2-9]\d*m|0?\.\d+[hd])$/;

// Whether a sleep's arguments wait 10 seconds or more: `sleep 30`, `Start-Sleep -Seconds 30`,
// `Start-Sleep -Milliseconds 15000`.
function longSleep(args: readonly string[]): boolean {
  let ms = false;
  for (const a of args) {
    const flag = a.toLowerCase();
    // PowerShell takes any unambiguous prefix of a parameter, and `-ms` is the alias of -Milliseconds.
    if (flag === "-ms" || (flag.length > 1 && "-milliseconds".startsWith(flag)))
      ms = true;
    else if (!a.startsWith("-"))
      return ms ? Number(a) >= 10_000 : LONG_SLEEP.test(a);
  }
  return false;
}

interface Level {
  poll: boolean;
  watch: boolean;
  read: boolean;
  sleep: boolean;
  long: boolean;
}
interface Fact {
  pos: number;
  read: boolean;
  sleep: boolean;
}

// The command a command runs, past assignments and wrappers (`builtin` too, which the shared reader leaves).
function runWords(words: readonly ShellWord[]): ShellWord[] {
  let w = commandWords(words);
  while (w[0] && base(w[0].val) === "builtin") w = commandWords(w.slice(1));
  return w;
}

// Whether a sorted list holds a position in [from, to].
function holdsAny(sorted: readonly number[], from: number, to: number) {
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if ((sorted[mid] ?? 0) < from) lo = mid + 1;
    else hi = mid;
  }
  return lo < sorted.length && (sorted[lo] ?? 0) <= to;
}

// The ranges of `src` that loop: bash loops from the AST, PowerShell's from their keyword to the end.
function loopRanges(src: string, a: ShellAnalysis): [number, number][] {
  const ranges: [number, number][] = [];
  const parsed = parseShell(src);
  if (!parsed) return ranges;
  // A loop the parser did not close (zsh `do;`) ends at the first `done` it rejected after it, else at the end.
  const unclosedEnd = (from: number): number =>
    parsed.skipped.find((k) => k.pos > from && k.text === "done")?.pos ??
    src.length;
  const walk = (node: SyntaxNode, offset: number): void => {
    if (node.type === "Word") return;
    if (LOOPS.has(node.type))
      ranges.push([
        offset + node.pos,
        node.end > node.pos
          ? offset + node.end
          : unclosedEnd(offset + node.pos),
      ]);
    forEachChild(node, (child) => {
      walk(child, offset);
    });
  };
  for (const { offset, script } of parsed.fragments) walk(script, offset);
  for (const { pos, text } of parsed.skipped)
    if (PS_LOOPS.has(text.toLowerCase())) ranges.push([pos, src.length]);
  for (const c of a.commands) {
    const first = c.words[0];
    const name = first?.val.toLowerCase() ?? "";
    if (!c.keyword && (PS_LOOPS.has(name) || PS_EACH.has(name)))
      ranges.push([c.start, src.length]);
  }
  return ranges;
}

function level(src: string, a: ShellAnalysis, depth: number): Level {
  const out: Level = {
    poll: false,
    watch: false,
    read: false,
    sleep: false,
    long: false,
  };
  const facts: Fact[] = [];
  for (const c of a.commands) {
    if (c.keyword) continue;
    const fact: Fact = { pos: c.start, read: false, sleep: false };
    let words = runWords(c.words);
    if (PS_EACH.has(base(words[0]?.val ?? ""))) {
      const open = words.findIndex((w) => w.val === "{");
      if (open > 0) words = runWords(words.slice(open + 1));
    }
    const name = base(words[0]?.val ?? "");
    if (SLEEPS.has(name)) {
      fact.sleep = true;
      out.long ||= longSleep(words.slice(1).map((w) => w.val));
    } else if (name === "gh" && isRead(words.slice(1).map((w) => w.val)))
      fact.read = true;
    const watching = wrapped(c.words).heads.some(
      (h) => base(c.words[h]?.val ?? "") === "watch",
    );
    for (const p of c.payloads) {
      if (p.remote || (p.kind !== "subst" && p.kind !== "shell")) continue;
      if (depth >= MAX_DEPTH) continue;
      const inner = level(p.text, p.analysis, depth + 1);
      out.poll ||= inner.poll;
      out.watch ||= inner.watch;
      out.long ||= inner.long;
      if (watching) out.watch ||= inner.read;
      else fact.read ||= inner.read;
      fact.sleep ||= inner.sleep;
    }
    out.read ||= fact.read;
    out.sleep ||= fact.sleep;
    facts.push(fact);
  }
  if (!out.poll && out.read && out.sleep) {
    const at = (pick: (f: Fact) => boolean) =>
      facts
        .filter(pick)
        .map((f) => f.pos)
        .sort((x, y) => x - y);
    const sleeps = at((f) => f.sleep);
    const reads = at((f) => f.read);
    out.poll = loopRanges(src, a).some(
      ([from, to]) => holdsAny(sleeps, from, to) && holdsAny(reads, from, to),
    );
  }
  return out;
}

// A command the reader reads: not over the cap, and the reading never fails it.
const check = (command: string, pick: (l: Level) => boolean): boolean => {
  if (command.length > CAP) return false;
  try {
    const a = analysis(command);
    return a.commands.length > 0 && pick(level(command, a, 0));
  } catch {
    return false;
  }
};

// A loop that sleeps and reads the forge, both inside it (its condition or body, up to its end).
export const pollLoop = (command: string): boolean =>
  check(command, (l) => l.poll);
// `watch` re-running a forge read, the read quoted or not.
export const watchRead = (command: string): boolean =>
  check(command, (l) => l.watch);
// A sleep of 10 seconds or more and a forge read command, anywhere in the command.
export const sleepRead = (command: string): boolean =>
  check(command, (l) => l.long && l.read);
