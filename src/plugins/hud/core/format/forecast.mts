import { BLOCKS, clock } from "./display.mjs";
import type {
  ForecastFacts,
  ForecastResult,
  ForecastSegment,
} from "../types.mjs";

export const TONE_RGB = {
  ok: 0x7f849c,
  warn: 0xf9e2af,
  bad: 0xf38ba8,
} as const;

export function sparkCells(
  values: readonly number[],
  rows: number,
  lo = 0,
  hi = 100,
): number[] {
  const out: number[] = [];
  for (let r = 0; r < rows; r++) {
    for (const v of values) {
      const share = (Math.min(hi, Math.max(lo, v)) - lo) / (hi - lo || 1);
      const eighths =
        Math.max(1, Math.round(share * rows * 8)) - (rows - 1 - r) * 8;
      const level = Math.min(8, Math.max(0, eighths));
      const codePoint = level ? (BLOCKS.codePointAt(level - 1) ?? 32) : 32;
      const color =
        v >= 80 ? TONE_RGB.bad : v >= 50 ? TONE_RGB.warn : TONE_RGB.ok;
      out.push(codePoint, color, 0x01000000);
    }
  }
  return out;
}

export function sparkRange(values: readonly number[]): [number, number] {
  if (!values.length) return [0, 10];
  const lo = Math.max(0, Math.min(...values) - 2);
  return [lo, Math.min(100, Math.max(lo + 10, Math.max(...values)))];
}

export function forecast({
  percent,
  usage,
  turns = 0,
  ttlMs,
  sinceMs,
  showCtx = true,
}: ForecastFacts): ForecastResult {
  const ctx = percent == null ? null : Math.round(percent);
  const total = usage
    ? usage.cache_read_input_tokens +
      usage.cache_creation_input_tokens +
      usage.input_tokens
    : 0;
  const hit =
    total > 0
      ? Math.round((100 * (usage?.cache_read_input_tokens ?? 0)) / total)
      : null;
  const left =
    usage && ttlMs != null && sinceMs != null ? ttlMs - sinceMs : null;
  const hints: string[] = [];
  if (ctx != null && ctx >= 80) hints.push("compact soon");
  const cold = hit != null && hit < 50 && turns > 1;
  if (cold) hints.push("cache cold");
  if (left != null && left <= 0) hints.push("cache expired");
  const segments: ForecastSegment[] = [
    showCtx && ctx != null
      ? {
          kind: "ctx",
          value: `${String(ctx)}%`,
          text: `ctx ${String(ctx)}%`,
          tone: ctx >= 80 ? "bad" : ctx >= 50 ? "warn" : "ok",
        }
      : null,
    hit == null
      ? null
      : {
          kind: "cache",
          value: `${String(hit)}%`,
          text: `cache ${String(hit)}%`,
          tone: cold ? "bad" : "ok",
        },
    left !== null && left > 0
      ? {
          kind: "ttl",
          value: clock(left),
          text: `ttl ${clock(left)}`,
          tone: left <= 60_000 ? "warn" : "ok",
        }
      : null,
    ...hints.map((text): ForecastSegment => ({
      kind: "hint",
      value: text,
      text,
      tone: text === "compact soon" ? "warn" : "bad",
    })),
  ].filter((x): x is ForecastSegment => x !== null);
  const text = segments.map((x) => x.text).join(" · ");
  return { ctx, hit, left, hints, text, segments };
}
