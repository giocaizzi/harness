// The AST walk behind scan(): every statement of a parse in source order becomes ScannedCommands. A simple command is
// one command; a compound command (if, while, for, case, a group, a function…) is its keywords as pseudo-commands
// (`keyword: true`) around the commands of its bodies. Pure; positions are absolute (a fragment's offset is added).

import type {
  AndOr,
  Command,
  CompoundList,
  Pipeline,
  PipelineNode,
  Redirection,
  Statement,
  TestExpression,
  Word,
} from "../vendor/unbash/parser.mjs";
import type { ScannedCommand, ShellWord } from "../types.mjs";
import type { Parsed } from "./parse.mjs";
import {
  arithmeticSubsts,
  assignmentOf,
  plain,
  wordOf,
  type InnerCode,
  type Read,
} from "./words.mjs";

interface Sinks {
  heredocs: string[];
  redirs: ShellWord[];
}
interface Made extends Partial<Sinks> {
  code: string;
  end: number;
  keyword?: boolean;
  pos: number;
  raw?: string;
  words: ShellWord[];
}

// Pieces of code joined by one space, except next to a redirection's own padding.
// A token the parser rejected that is shell syntax rather than a command name.
const SYNTAX = /^(?:[;&|(){}]+|then|else|elif|fi|do|done|esac|in)$/;

function glue(codes: readonly string[]): string {
  let s = "";
  for (const c of codes)
    s +=
      s.endsWith(" ") && c.startsWith(" ")
        ? c.slice(1)
        : s && !s.endsWith(" ") && !c.startsWith(" ")
          ? ` ${c}`
          : c;
  return s;
}

/** Walk a parse into the commands it runs, in source order. */
export function emit(
  src: string,
  parsed: Parsed,
  inner: InnerCode,
): ScannedCommand[] {
  const out: ScannedCommand[] = [];
  let fsrc = src;
  let offset = 0;
  // Where the current fragment's text ends: a command past it is read again by the next fragment.
  let limit = Infinity;
  // The separator the next emitted command takes, and a `time`/`!` prefix that joins it.
  let pending: string | null = null;
  let lead: { code: string; words: ShellWord[] } | null = null;
  const word = (w: Word): Read => wordOf(w, inner);

  function push(m: Made): void {
    if (offset + m.pos >= limit) {
      lead = null;
      return;
    }
    const words = lead ? [...lead.words, ...m.words] : m.words;
    const code = (lead?.code ?? "") + m.code;
    const cmd: ScannedCommand = {
      start: offset + m.pos,
      end: offset + m.end,
      raw: m.raw ?? src.slice(offset + m.pos, offset + m.end),
      code,
      words,
      heredocs: m.heredocs ?? [],
      redirs: m.redirs ?? [],
      payloads: [],
      sep: pending ?? (out.length ? ";" : ""),
    };
    if (m.keyword) cmd.keyword = true;
    lead = null;
    pending = null;
    out.push(cmd);
  }
  const keyword = (words: ShellWord[], codes: string[], pos: number): void => {
    push({
      words,
      code: glue(codes),
      pos,
      end: pos,
      raw: words.map((w) => w.raw).join(" "),
      keyword: true,
    });
  };
  const kw = (text: string, pos: number): void => {
    keyword([plain(text)], [text], pos);
  };
  // A keyword in the middle of a compound command: its own `;`-separated command.
  const mid = (text: string, pos: number): void => {
    pending = ";";
    kw(text, pos);
  };

  // A redirection's code; its target joins `redirs` when it writes, its body `heredocs`.
  function redirection(r: Redirection, into: Sinks): string {
    const d = r.descriptor;
    const fd = !d
      ? ""
      : d.type === "FileDescriptor"
        ? String(d.value)
        : `{${d.name}}`;
    if (r.type === "HereDoc") {
      const body = r.body.text.replace(/\n$/, "");
      into.heredocs.push(
        r.operator === "<<-" ? body.replace(/^\t+/gm, "") : body,
      );
      return ` ${fd}${r.operator}${r.delimiter?.value ?? ""} `;
    }
    const target = r.target ? word(r.target) : undefined;
    if (
      r.type === "Redirect" &&
      target &&
      r.operator.includes(">") &&
      !(r.operator === ">&" && /^(?:\d+|-)$/.test(target.word.val))
    )
      into.redirs.push(target.word);
    return ` ${fd}${r.operator}${target?.code ?? ""} `;
  }
  const redirected = (codes: string[], rs: readonly Redirection[]): Sinks => {
    const sinks: Sinks = { heredocs: [], redirs: [] };
    for (const r of rs) codes.push(redirection(r, sinks));
    return sinks;
  };
  // The closing keyword of a compound command (`done`, `fi`, `esac`, `}`) carries its redirections.
  function closer(
    text: string,
    pos: number,
    rs: readonly Redirection[],
    sep = ";",
  ): void {
    pending = sep;
    const codes = text ? [text] : [];
    const sinks = redirected(codes, rs);
    push({
      words: text ? [plain(text)] : [],
      code: glue(codes),
      pos,
      end: pos,
      raw: text,
      keyword: true,
      ...sinks,
    });
  }

  function command(c: Command): void {
    const words: ShellWord[] = [];
    const codes: string[] = [];
    const sinks: Sinks = { heredocs: [], redirs: [] };
    const items = [...c.prefix, ...(c.name ? [c.name] : []), ...c.suffix].sort(
      (a, b) => a.pos - b.pos,
    );
    for (const it of items) {
      if (it.type === "Word" || it.type === "Assignment") {
        const r = it.type === "Word" ? word(it) : assignmentOf(it, inner);
        words.push(r.word);
        codes.push(r.code);
      } else codes.push(redirection(it, sinks));
    }
    if (words.length || codes.some((x) => x.trim()))
      push({ words, code: glue(codes), pos: c.pos, end: c.end, ...sinks });
  }

  // `[[ … ]]`: the operators and operands in source order.
  function testWords(e: TestExpression, into: Read[]): void {
    const op = (t: string): number => into.push({ word: plain(t), code: t });
    switch (e.type) {
      case "TestUnary":
        op(e.operator);
        into.push(word(e.operand));
        break;
      case "TestBinary":
        into.push(word(e.left));
        op(e.operator);
        into.push(word(e.right));
        break;
      case "TestLogical":
        e.operands.forEach((o, i) => {
          if (i) op(e.operator);
          testWords(o, into);
        });
        break;
      case "TestNot":
        e.negations.forEach(() => op("!"));
        testWords(e.operand, into);
        break;
      case "TestGroup":
        op("(");
        testWords(e.expression, into);
        op(")");
        break;
    }
  }

  // A command that runs although it is not a simple command: `[[ … ]]`, `(( … ))`.
  function leaf(
    pos: number,
    end: number,
    parts: Read[],
    rs: readonly Redirection[],
  ): void {
    const codes = parts.map((p) => p.code);
    const sinks = redirected(codes, rs);
    push({
      words: parts.map((p) => p.word),
      code: glue(codes),
      pos,
      end,
      ...sinks,
    });
  }
  const arithmetic = (
    text: string,
    expressions: Parameters<typeof arithmeticSubsts>[0][],
  ): Read => ({
    word: {
      val: text,
      raw: text,
      quoted: false,
      substs: expressions.flatMap((e) => arithmeticSubsts(e)),
    },
    code: text,
  });

  function statements(list: CompoundList | readonly Statement[]): void {
    const all = "commands" in list ? list.commands : list;
    all.forEach((s, i) => {
      const prev = all[i - 1];
      if (prev) pending = gap(prev);
      node(s.command);
    });
  }
  // What separates a statement from the next: a background `&`, a `;`, or a newline.
  function gap(prev: Statement): string {
    if (prev.background) return "&";
    let i = prev.end;
    while (" \t\r".includes(fsrc[i] ?? "x")) i++;
    return fsrc[i] === ";" ? ";" : "\n";
  }

  function pipeline(n: Pipeline): void {
    for (const p of n.prefixes) {
      lead ??= { code: "", words: [] };
      if (p.type === "Negation") lead.code += "! ";
      else {
        const text = fsrc.slice(p.pos, p.end).trim().split(/\s+/);
        lead.words.push(...text.map(plain));
        lead.code += `${text.join(" ")} `;
      }
    }
    n.commands.forEach((c, i) => {
      if (i) pending = n.operators[i - 1] ?? "|";
      node(c);
    });
  }

  function node(
    n: PipelineNode | AndOr | CompoundList,
    rs: readonly Redirection[] = [],
  ): void {
    switch (n.type) {
      case "AndOr":
        n.commands.forEach((c, i) => {
          if (i) pending = n.operators[i - 1] ?? "&&";
          node(c);
        });
        break;
      case "Pipeline":
        pipeline(n);
        break;
      case "Command":
        command(n);
        break;
      case "Redirected":
        node(n.command, n.redirects);
        break;
      case "CompoundList":
        statements(n);
        break;
      case "If":
        kw("if", n.pos);
        statements(n.clause);
        mid("then", n.then.pos);
        statements(n.then);
        for (const e of n.elif) {
          mid("elif", e.pos);
          statements(e.clause);
          mid("then", e.then.pos);
          statements(e.then);
        }
        if (n.else) {
          mid("else", n.else.pos);
          statements(n.else);
        }
        closer("fi", n.end, rs);
        break;
      case "While":
        kw(n.kind, n.pos);
        statements(n.clause);
        mid("do", n.body.pos);
        statements(n.body);
        closer("done", n.end, rs);
        break;
      case "For":
      case "Select": {
        const head = n.type === "For" ? "for" : "select";
        const items: Read[] = [{ word: plain(head), code: head }, word(n.name)];
        if (n.wordlist) {
          items.push({ word: plain("in"), code: "in" });
          for (const w of n.wordlist) items.push(word(w));
        }
        keyword(
          items.map((r) => r.word),
          items.map((r) => r.code),
          n.pos,
        );
        mid("do", n.body.pos);
        statements(n.body);
        closer("done", n.end, rs);
        break;
      }
      case "ArithmeticFor": {
        const parts = [n.initialize, n.test, n.update];
        const text = `((${parts.map((e) => (e ? fsrc.slice(e.pos, e.end) : "")).join("; ")}))`;
        leaf(n.pos, n.pos, [arithmetic(text, parts)], []);
        mid("do", n.body.pos);
        statements(n.body);
        closer("done", n.end, rs);
        break;
      }
      case "ArithmeticCommand":
        leaf(n.pos, n.end, [arithmetic(`((${n.body}))`, [n.expression])], rs);
        break;
      case "TestCommand": {
        const parts: Read[] = [{ word: plain("[["), code: "[[" }];
        testWords(n.expression, parts);
        parts.push({ word: plain("]]"), code: "]]" });
        leaf(n.pos, n.end, parts, rs);
        break;
      }
      case "Case": {
        const subject = word(n.word);
        keyword(
          [plain("case"), subject.word, plain("in")],
          ["case", subject.code, "in"],
          n.pos,
        );
        n.items.forEach((item, i) => {
          const prev = n.items[i - 1];
          if (prev) pending = prev.terminator ?? ";;";
          const pats = item.pattern.map(word);
          keyword(
            pats.map((r) => r.word),
            [pats.map((r) => r.code).join("|")],
            item.pos,
          );
          pending = ")";
          statements(item.body);
        });
        closer("esac", n.end, rs);
        break;
      }
      case "BraceGroup":
        kw("{", n.pos);
        statements(n.body);
        closer("}", n.end, rs);
        break;
      case "Subshell":
        pending = "(";
        statements(n.body);
        if (rs.length) closer("", n.end, rs, ")");
        pending = ")";
        break;
      case "Function": {
        const name = word(n.name);
        keyword([name.word], [name.code], n.pos);
        node(n.body);
        break;
      }
      case "Coproc": {
        const name = n.name ? word(n.name) : undefined;
        keyword(
          [plain("coproc"), ...(name ? [name.word] : [])],
          ["coproc", ...(name ? [name.code] : [])],
          n.pos,
        );
        node(n.body);
        break;
      }
    }
  }

  for (const f of parsed.fragments) {
    offset = f.offset;
    fsrc = src.slice(offset);
    limit = f.end;
    statements(f.script.commands);
    limit = Infinity;
    const skipped = f.skip;
    if (skipped) {
      offset = 0;
      pending = ";";
      push({
        words: [plain(skipped.text)],
        code: skipped.text,
        pos: skipped.pos,
        end: skipped.pos + skipped.text.length,
        // A rejected `fi`, `done`, `)` or `;` is syntax, not a command: it never counts as a step.
        ...(SYNTAX.test(skipped.text) ? { keyword: true } : {}),
      });
    }
  }
  return out;
}
