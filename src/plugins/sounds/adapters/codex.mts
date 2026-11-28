import { type AlertLevel, type AlertLevels, settle } from "../core/alerts.mjs";
import type {
  CodexTurnFacts,
  CodexHookPayload,
  CodexStopOptions,
  CodexStopResult,
} from "./types.mjs";
import { readFileSync, mkdirSync, writeFileSync } from "node:fs";
import { afplay } from "./play.mjs";
import { join } from "node:path";

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isAlertLevel = (value: unknown): value is AlertLevel =>
  value === 0 || value === 80 || value === 90 || value === 100;

const parseAlertLevels = (raw: string): AlertLevels => {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) return {};
    const levels: AlertLevels = {};
    if (isAlertLevel(parsed.ctx)) levels.ctx = parsed.ctx;
    if (isAlertLevel(parsed.five_hour)) levels.five_hour = parsed.five_hour;
    if (isAlertLevel(parsed.seven_day)) levels.seven_day = parsed.seven_day;
    if (isAlertLevel(parsed.spend_limit)) {
      levels.spend_limit = parsed.spend_limit;
    }
    return levels;
  } catch {
    return {};
  }
};

/** Extract turn start time, error state, and context percentage from rollout JSONL lines. */
export function turnFacts(
  lines: readonly string[],
  turnId: string,
): CodexTurnFacts {
  let startedMs: number | null = null;
  let error = false;
  let pct: number | null = null;
  for (const line of lines) {
    let entry: unknown;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    if (!isRecord(entry) || entry.type !== "event_msg") continue;
    const payload = isRecord(entry.payload) ? entry.payload : null;
    if (!payload) continue;
    if (
      payload.type === "task_started" &&
      payload.turn_id === turnId &&
      typeof payload.started_at === "number"
    ) {
      startedMs = payload.started_at * 1000;
      error = false;
    } else if (payload.type === "error") {
      error = true;
    } else if (payload.type === "token_count" && isRecord(payload.info)) {
      const windowSize = payload.info.model_context_window;
      const usage = isRecord(payload.info.last_token_usage)
        ? payload.info.last_token_usage.total_tokens
        : undefined;
      if (
        typeof windowSize === "number" &&
        windowSize > 0 &&
        typeof usage === "number"
      ) {
        pct = Math.round((usage / windowSize) * 100);
      }
    }
  }
  return { startedMs, error, pct };
}

/** Settle a Codex Stop hook turn, persist context alert levels, play clips, and return any system notice. */
export function stop(
  payload: CodexHookPayload,
  {
    now = Date.now(),
    dataDir,
    read = (filePath: string) => readFileSync(filePath, "utf8"),
    play = afplay,
  }: CodexStopOptions,
): CodexStopResult {
  const facts = turnFacts(
    read(payload.transcript_path).split("\n"),
    payload.turn_id,
  );
  const statePath = join(
    dataDir,
    `sounds-codex-${payload.session_id.replace(/[^\w-]/g, "")}.json`,
  );
  let before: AlertLevels = {};
  try {
    before = parseAlertLevels(read(statePath));
  } catch {
    // first turn of the session
  }
  const result = settle({
    durationMs: facts.startedMs === null ? 0 : now - facts.startedMs,
    error: facts.error,
    pct: facts.pct,
    before,
  });
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(statePath, JSON.stringify(result.now));
  for (const clip of result.clips) play(clip);
  return result.notices.length > 0
    ? { systemMessage: result.notices.join(" · ") }
    : {};
}

export const isCodexHookPayload = (value: unknown): value is CodexHookPayload =>
  isRecord(value) &&
  typeof value.session_id === "string" &&
  typeof value.transcript_path === "string" &&
  typeof value.turn_id === "string";
