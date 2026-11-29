import { ISO, MONTHS } from "./commits.mjs";
import { type FeatureOptions } from "./settings.mjs";
import { GLYPH } from "./glyphs.mjs";
import { pass } from "./scan.mjs";
import { mark } from "../markup.mjs";

export function ago(ms: number, now: number): string {
  const d = Math.round((now - ms) / 1000);
  const a = Math.abs(d);
  const v =
    a < 60
      ? `${String(a)}s`
      : a < 3600
        ? `${String(Math.floor(a / 60))}m`
        : a < 86400
          ? `${String(Math.floor(a / 3600))}h`
          : a < 86400 * 60
            ? `${String(Math.floor(a / 86400))}d`
            : a < 86400 * 730
              ? `${String(Math.floor(a / (86400 * 30)))}mo`
              : `${String(Math.floor(a / (86400 * 365)))}y`;
  return d >= 0 ? `${v} ago` : `in ${v}`;
}

export function local(ms: number, now: number): string {
  const d = new Date(ms);
  const hm = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  const year =
    d.getFullYear() === new Date(now).getFullYear()
      ? ""
      : ` ${String(d.getFullYear())}`;
  const month = MONTHS[d.getMonth()] ?? "";
  return `${String(d.getDate())} ${month}${year} ${hm}`;
}

function formatTimeToken(
  all: string,
  y: string | undefined,
  mo: string | undefined,
  d: string | undefined,
  h: string | undefined,
  mi: string | undefined,
  s: string | undefined,
  zone: string | undefined,
  ft: FeatureOptions,
  fmt: string,
  now: number,
): string {
  if (!all || !y || !mo || !d || !h || !mi) return "";
  const iso = `${y}-${mo}-${d}T${h}:${mi}:${s ?? "00"}${zone ? (zone === "Z" ? "Z" : zone.replace(/^([+-]\d{2})(\d{2})$/, "$1:$2")) : ""}`;
  const ms = Date.parse(iso);
  if (Number.isNaN(ms) || Number(mo) > 12 || Number(d) > 31) return all;
  const abs = local(ms, now);
  const rel = ago(ms, now);
  const head = fmt === "relative" ? rel : abs;
  const label =
    (ft.glyph ? `${GLYPH.clock} ` : "") +
    mark("time", head, ft.colour) +
    (fmt === "both" ? ` ${mark("dim", `(${rel})`, ft.colour)}` : "");
  return label;
}

export function rewriteTimes(
  text: string,
  ft: FeatureOptions,
  fmt: string,
  now: number,
): string {
  return pass(text, ISO, (all, y, mo, d, h, mi, s, zone) =>
    formatTimeToken(all, y, mo, d, h, mi, s, zone, ft, fmt, now),
  );
}

export const times = rewriteTimes;

export const OK =
  /^(?:pass(?:ed|ing)?|ok|success(?:ful)?|succeeded|green|✓|✔|✅|✔️)$/i;
export const BAD =
  /^(?:fail(?:ed|ing|ure)?|errou?red|error|broken|red|✗|✘|❌)$/i;
export const SKIP = /^(?:skip(?:ped)?|pending|⊘|⏭|⏭️)$/i;
export const STATUS_WORD =
  "(?:pass(?:ed|ing)?|ok|success(?:ful)?|succeeded|green|fail(?:ed|ing|ure)?|errored|error|broken|red|skip(?:ped)?|pending|✓|✔️?|✅|✗|✘|❌|⊘|⏭️?)";
export const SYMBOL: Record<string, string> = { ok: "✓", bad: "✗", skip: "⊘" };
