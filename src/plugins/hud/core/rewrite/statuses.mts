import { BAD, OK, SKIP, STATUS_WORD, SYMBOL } from "./times.mjs";
import { type FeatureOptions } from "./settings.mjs";
import { kept } from "./scan.mjs";
import { mark } from "../markup.mjs";

const statusOf = (w: string): string | null =>
  OK.test(w) ? "ok" : BAD.test(w) ? "bad" : SKIP.test(w) ? "skip" : null;

function badge(word: string, ft: FeatureOptions): string {
  const s = statusOf(word);
  if (!s) return word;
  const symbolOnly = /^[^\w]+$/.test(word);
  const text = symbolOnly
    ? (SYMBOL[s] ?? "")
    : ft.glyph
      ? `${SYMBOL[s] ?? ""} ${word}`
      : word;
  return mark(s, text, ft.colour);
}

export function summary(n: Record<string, number>, ft: FeatureOptions): string {
  return ["ok", "bad", "skip"]
    .filter((k) => Boolean(n[k]))
    .map((k) => mark(k, `${String(n[k] ?? 0)} ${SYMBOL[k] ?? ""}`, ft.colour))
    .join(" · ");
}

const ITEM = /^(\s*(?:[-*+]|\d+[.)])\s+)(.*)$/;
const TAIL = new RegExp(
  `^(.*?\\S)(\\s*(?::|—|–|\\s-|→|->|=|\\.\\.\\.|…)\\s*|\\s+\\()(\\*{0,2})(${STATUS_WORD})(\\*{0,2})(\\)?)(\\s*\\.?)$`,
  "iu",
);
const HEAD = new RegExp(
  `^(\\*{0,2})(✓|✔️?|✅|✗|✘|❌|⊘|⏭️?|PASS(?:ED)?|FAIL(?:ED)?|OK|SKIP(?:PED)?|ERROR)(\\*{0,2})(:?\\s+)(\\S.*)$`,
  "u",
);
const NAMED = /^(\s*[^\s:|>#-][^:|]{0,60}:\s*)(\S+)(\s*\.?)$/;

function statusText(
  s: string,
  ft: FeatureOptions,
  count: (st: string | null) => void,
): string | null {
  let m = TAIL.exec(s);
  if (m && (!m[6] || (m[2]?.includes("(") ?? false))) {
    count(statusOf(m[4] ?? ""));
    return `${m[1] ?? ""}${m[2] ?? ""}${m[3] ?? ""}${badge(m[4] ?? "", ft)}${m[5] ?? ""}${m[6] ?? ""}${m[7] ?? ""}`;
  }
  m = HEAD.exec(s);
  if (m) {
    count(statusOf(m[2] ?? ""));
    return `${m[1] ?? ""}${badge(m[2] ?? "", ft)}${m[3] ?? ""}${m[4] ?? ""}${m[5] ?? ""}`;
  }
  return null;
}

function transformTableStatusLine(
  line: string,
  ft: FeatureOptions,
  count: (st: string | null) => void,
): string {
  return line.replace(/(?<=\|)([^|]*)(?=\|)/g, (cell) => {
    const w = cell.trim().replace(/^\*\*(.*)\*\*$/, "$1");
    const s = statusOf(w);
    if (!s) return cell;
    count(s);
    return cell.replace(w, badge(w, ft));
  });
}

function transformListStatusLine(
  line: string,
  ft: FeatureOptions,
  count: (st: string | null) => void,
): string {
  const execRes = ITEM.exec(line);
  if (execRes?.[1] !== undefined && execRes[2] !== undefined) {
    const lead = execRes[1];
    const body = execRes[2];
    const t = statusText(body, ft, count);
    return t ? lead + t : line;
  }
  return line;
}

function transformNamedStatusLine(line: string, ft: FeatureOptions): string {
  const m = NAMED.exec(line);
  return m?.[1] &&
    m[2] &&
    m[3] !== undefined &&
    statusOf(m[2]) &&
    !line.includes("`")
    ? `${m[1]}${badge(m[2], ft)}${m[3]}`
    : line;
}

export function rewriteStatuses(text: string, ft: FeatureOptions): string {
  const out: string[] = [];
  let n: Record<string, number> | null = null;
  const close = (): void => {
    if (n && (n.ok ?? 0) + (n.bad ?? 0) + (n.skip ?? 0) >= 2)
      out.push("", summary(n, ft));
    n = null;
  };
  let kind: string | null = null;
  for (const [line, keep] of kept(text)) {
    if (keep) {
      close();
      kind = null;
      out.push(line);
      continue;
    }
    const k = /^\s*\|/.test(line) ? "table" : ITEM.test(line) ? "list" : null;
    if (k !== kind) {
      close();
      kind = k;
    }
    if (k) n ??= { ok: 0, bad: 0, skip: 0 };
    const count = (s: string | null): void => {
      if (s && n) n[s] = (n[s] ?? 0) + 1;
    };
    if (k === "table") {
      out.push(transformTableStatusLine(line, ft, count));
      continue;
    }
    if (k === "list") {
      out.push(transformListStatusLine(line, ft, count));
      continue;
    }
    out.push(transformNamedStatusLine(line, ft));
  }
  close();
  return out.join("\n");
}

export const status = rewriteStatuses;

export const STATE_TTL_MS = 5 * 60_000;
