// Words from the AST: a `Word` (or an assignment) becomes a ShellWord plus its code, the text a rule matches (quoted
// parts blanked as `""`, an unquoted `$(…)` read again as code). Pure; the nested-code reader is injected so this module
// does not import the scanner that uses it.

import type {
  ArithmeticExpression,
  Assignment,
  DoubleQuotedChild,
  ParameterOperation,
  Word,
  WordPart,
} from "../vendor/unbash/parser.mjs";
import type { ShellWord } from "../types.mjs";

export type InnerCode = (src: string) => string;
export interface Read {
  code: string;
  word: ShellWord;
}
interface Subst {
  quoted: boolean;
  text: string;
}
type Part = WordPart | DoubleQuotedChild;

const QUOTED = new Set([
  "SingleQuoted",
  "DoubleQuoted",
  "AnsiCQuoted",
  "LocaleString",
]);

export const plain = (text: string): ShellWord => ({
  val: text,
  raw: text,
  quoted: false,
  substs: [],
});

// The text inside `$(…)`, `` `…` `` or `<(…)`; the whole rest when unclosed.
const inside = (text: string, open: number, close: string): string =>
  text.slice(open, text.length > open && text.endsWith(close) ? -1 : undefined);
const commandText = (text: string): string =>
  text.startsWith("$(") ? inside(text, 2, ")") : inside(text, 1, "`");

const operands = (op: ParameterOperation | undefined): (Word | undefined)[] => {
  if (!op) return [];
  if ("operand" in op) return [op.operand];
  if ("pattern" in op) return [op.pattern, op.replacement];
  if ("offset" in op) return [op.offset, op.length];
  return [];
};

function fromParts(
  parts: readonly Part[] | undefined,
  quoted: boolean,
  out: Subst[],
): void {
  for (const p of parts ?? []) {
    switch (p.type) {
      case "CommandExpansion":
        out.push({ text: commandText(p.text), quoted });
        break;
      case "ProcessSubstitution":
        out.push({ text: inside(p.text, 2, ")"), quoted });
        break;
      case "DoubleQuoted":
      case "LocaleString":
        fromParts(p.parts, true, out);
        break;
      case "ParameterExpansion":
        for (const w of [p.index, ...operands(p.operation)])
          fromParts(w?.parts, quoted, out);
        break;
      case "ArithmeticExpansion":
        fromArithmetic(p.expression, quoted, out);
        break;
      case "Glob":
      case "ExtendedGlob":
      case "BraceExpansion":
        fromParts(p.parts, quoted, out);
        break;
      default:
        break;
    }
  }
}

function fromArithmetic(
  e: ArithmeticExpression | undefined,
  quoted: boolean,
  out: Subst[],
): void {
  if (!e) return;
  switch (e.type) {
    case "ArithmeticBinary":
      fromArithmetic(e.left, quoted, out);
      fromArithmetic(e.right, quoted, out);
      break;
    case "ArithmeticUnary":
      fromArithmetic(e.operand, quoted, out);
      break;
    case "ArithmeticTernary":
      fromArithmetic(e.test, quoted, out);
      fromArithmetic(e.consequent, quoted, out);
      fromArithmetic(e.alternate, quoted, out);
      break;
    case "ArithmeticGroup":
      fromArithmetic(e.expression, quoted, out);
      break;
    case "ArithmeticWord":
      fromParts(e.parts, quoted, out);
      break;
    case "ArithmeticCommandExpansion":
      out.push({ text: commandText(e.text), quoted });
      break;
  }
}

/** The substitutions inside an arithmetic expression (`(( … ))`). */
export function arithmeticSubsts(e: ArithmeticExpression | undefined): Subst[] {
  const out: Subst[] = [];
  fromArithmetic(e, false, out);
  return out;
}

function partCode(p: WordPart, inner: InnerCode): string {
  if (QUOTED.has(p.type)) return '""';
  if (p.type !== "CommandExpansion") return p.text;
  const text = commandText(p.text);
  return p.text.startsWith("$(") ? `$(${inner(text)})` : `\`${inner(text)}\``;
}

/** A Word as a ShellWord and its code. */
export function wordOf(w: Word, inner: InnerCode): Read {
  const substs: Subst[] = [];
  fromParts(w.parts, false, substs);
  return {
    word: {
      val: w.value,
      raw: w.text,
      quoted: (w.parts ?? []).some((p) => QUOTED.has(p.type)),
      substs,
    },
    code: w.parts?.length
      ? w.parts.map((p) => partCode(p, inner)).join("")
      : w.text,
  };
}

/** An assignment (`x=1`, `x+=1`, `a[1]=2`, `a=(b c)`) as one ShellWord whose value is `name=…`, and its code. */
export function assignmentOf(a: Assignment, inner: InnerCode): Read {
  if (a.value.type === "Word") {
    const head = a.text.slice(0, a.value.pos - a.pos);
    const v = wordOf(a.value, inner);
    return {
      word: { ...v.word, val: head + v.word.val, raw: a.text },
      code: head + v.code,
    };
  }
  const items = a.value.elements.map((w) => wordOf(w, inner));
  return {
    word: {
      val: a.text,
      raw: a.text,
      quoted: items.some((r) => r.word.quoted),
      substs: items.flatMap((r) => r.word.substs),
    },
    code: `${a.text.slice(0, a.text.indexOf("(") + 1)}${items.map((r) => r.code).join(" ")})`,
  };
}
