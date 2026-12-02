// A shell command split into words and separators in one linear pass (pure: no I/O). A quoted string is one inert
// word, so `"done"`, `> done.txt` or an echoed script never look like shell keywords; the code inside `$( … )` and
// backticks stays live (a separator on each side), also inside a double-quoted string.
export interface Tok {
  // The word as the keyword check sees it: quoted text is inert (`Q…`), an escaped character is `_`.
  t: string;
  // The word with its quotes and escapes removed (`g"h"` and `\gh` are `gh`).
  w: string;
  sep: boolean;
  // The raw text of a quoted word (what a `-c` or `watch` argument runs).
  q?: string;
}

const NEUTRAL = /[\s;&|(){}]/g;

export function tokenize(src: string): Tok[] {
  const out: Tok[] = [];
  let word = "";
  let plain = "";
  let has = false;
  let quoted: string | undefined;
  const flush = () => {
    if (has) out.push({ t: word, w: plain, sep: false, q: quoted });
    word = "";
    plain = "";
    has = false;
    quoted = undefined;
  };
  const sep = (c: string) => {
    flush();
    out.push({ t: c, w: c, sep: true });
  };
  const add = (t: string, w = t) => {
    word += t;
    plain += w;
    has = true;
  };
  const text = (raw: string) => {
    add(`Q${raw.replace(NEUTRAL, "_")}`, raw);
    quoted = raw;
  };
  // A double-quoted string from `i` (past its quote): literal text is one inert word, $( ) and backticks are code.
  const dquote = (from: number): number => {
    let i = from;
    let lit = "";
    let nextQuote = -2;
    const emit = () => {
      text(lit);
      lit = "";
    };
    while (i < src.length) {
      const c = src[i] ?? "";
      if (c === "\\") {
        lit += src[i + 1] ?? "";
        i += 2;
      } else if (c === '"') {
        emit();
        quoted = src.slice(from, i);
        return i + 1;
      } else if (c === "$" && src[i + 1] === "(") {
        emit();
        sep(";");
        i = code(i + 2, ")");
        sep(";");
      } else if (c === "`") {
        // A backtick is a substitution only when it closes before the string does (PowerShell's escape, as in
        // "`$true", has no partner).
        if (nextQuote < i) nextQuote = src.indexOf('"', i + 1);
        const close = src.indexOf("`", i + 1);
        if (close >= 0 && (nextQuote < 0 || close < nextQuote)) {
          emit();
          sep(";");
          i = code(i + 1, "`");
          sep(";");
        } else {
          lit += c;
          i++;
        }
      } else {
        lit += c;
        i++;
      }
    }
    emit();
    return i;
  };
  // Code from `from`; with `stop` set, up to and past its closing `)` or backtick.
  const code = (from: number, stop: ")" | "`" | ""): number => {
    let i = from;
    let depth = 0;
    while (i < src.length) {
      const c = src[i] ?? "";
      if (c === "\\") {
        if (src[i + 1] === "\n") flush();
        else add("_", src[i + 1] ?? "");
        i += 2;
      } else if (c === "'") {
        const e = src.indexOf("'", i + 1);
        const end = e < 0 ? src.length : e;
        text(src.slice(i + 1, end));
        i = end + 1;
      } else if (c === '"') {
        i = dquote(i + 1);
      } else if (c === "`") {
        sep(";");
        i++;
        if (stop === "`") return i;
      } else if (c === "$" && src[i + 1] === "{") {
        const e = src.indexOf("}", i);
        add("_");
        i = e < 0 ? src.length : e + 1;
      } else if (c === "$" && src[i + 1] === "(") {
        i++;
      } else if (c === ")" && stop === ")" && depth === 0) {
        flush();
        return i + 1;
      } else if (c === "&") {
        // `&>log`, `>&2` and `2>&1` redirect; only a lone `&` or `&&` ends a command.
        if (src[i - 1] === ">" || src[i - 1] === "<" || src[i + 1] === ">")
          add(c);
        else sep(c);
        i++;
      } else if (";|{}()\n".includes(c)) {
        if (c === "(") depth++;
        if (c === ")") depth--;
        sep(c);
        i++;
      } else if (/\s/.test(c)) {
        flush();
        i++;
      } else {
        add(c);
        i++;
      }
    }
    flush();
    return i;
  };
  code(0, "");
  return out;
}

// Command position: the start, after a separator, or after a keyword that takes a command.
const OPENERS = new Set([
  "do",
  "then",
  "else",
  "elif",
  "if",
  "while",
  "until",
  "!",
  "time",
]);
export function positions(toks: Tok[]): boolean[] {
  const out: boolean[] = [];
  let pos = true;
  for (const tk of toks) {
    const at: boolean = !tk.sep && pos;
    pos = tk.sep || (at && OPENERS.has(tk.t));
    out.push(at);
  }
  return out;
}
