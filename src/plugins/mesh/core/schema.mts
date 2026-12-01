// Validation of the two files other processes write. A reader never trusts them: another agent, a crash mid-write or
// a hand edit can leave anything on disk, so each file is parsed into a typed value or refused with a reason.
// Hand-written guards rather than a schema library: a plugin installs alone, without node_modules, so its emitted
// modules can import nothing but node's own.

import {
  INBOUND_MODES,
  SCHEMA_VERSION,
  type Inbound,
  type MeshMessage,
  type Parsed,
  type SessionEntry,
  type WakeCaps,
  type WakeLock,
  type WakeRecord,
  type WakeState,
} from "./types.mjs";

const ID = /^[a-z0-9][a-z0-9._-]{0,63}$/;

/** Whether `value` can be a session id: it becomes a file name, so it may hold no separator or dot-dot. */
export const isSafeId = (value: unknown): value is string =>
  typeof value === "string" && ID.test(value) && !value.includes("..");

/** The one object guard of the plugin: an object, not an array. Its fields remain `unknown`. */
export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isFiniteNumber = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);

const fail = <T,>(error: string): Parsed<T> => ({ ok: false, error });

const nullableString = (value: unknown): string | null | undefined =>
  value === null || typeof value === "string" ? value : undefined;

/** A display name: lower case, digits, dot, dash, underscore; 1-48 characters. No whitespace, so it is safe to print. */
export const isValidName = (value: unknown): value is string =>
  typeof value === "string" && /^[a-z0-9][a-z0-9._-]{0,47}$/.test(value);

/** Parse `JSON.parse` output into a registry entry. */
export function parseEntry(raw: unknown): Parsed<SessionEntry> {
  if (!isRecord(raw)) return fail("entry is not an object");
  if (raw.version !== SCHEMA_VERSION) return fail("unsupported entry version");
  const { id, name, harness, cwd, description } = raw;
  if (!isSafeId(id)) return fail("entry id is not a safe id");
  if (!isValidName(name)) return fail("entry name is not a valid name");
  if (typeof harness !== "string") return fail("entry harness is missing");
  if (typeof cwd !== "string") return fail("entry cwd is missing");
  if (!isFiniteNumber(raw.pid) || !Number.isInteger(raw.pid) || raw.pid < 1) {
    return fail("entry pid is not a process id");
  }
  const startedMs = raw.pidStartedAt;
  if (startedMs !== null && !isFiniteNumber(startedMs)) {
    return fail("entry pidStartedAt is not a time");
  }
  const repo = nullableString(raw.repo);
  const branch = nullableString(raw.branch);
  if (repo === undefined || branch === undefined) {
    return fail("entry repo or branch is not a string");
  }
  // Entries written before worktrees were recorded have no field: read them as outside any worktree.
  const worktree =
    raw.worktree === undefined ? null : nullableString(raw.worktree);
  if (worktree === undefined) return fail("entry worktree is not a string");
  if (!isFiniteNumber(raw.startedAt) || !isFiniteNumber(raw.updatedAt)) {
    return fail("entry times are not numbers");
  }
  const inbound = INBOUND_MODES.find((mode) => mode === raw.inbound);
  if (inbound === undefined) return fail("entry inbound mode is unknown");
  if (description !== undefined && typeof description !== "string") {
    return fail("entry description is not a string");
  }
  return {
    ok: true,
    value: {
      version: SCHEMA_VERSION,
      id,
      name,
      ...(description === undefined ? {} : { description }),
      harness,
      pid: raw.pid,
      pidStartedAt: startedMs,
      cwd,
      repo,
      worktree,
      branch,
      startedAt: raw.startedAt,
      updatedAt: raw.updatedAt,
      inbound,
    },
  };
}

/** Parse `JSON.parse` output into a message. */
export function parseMessage(raw: unknown): Parsed<MeshMessage> {
  if (!isRecord(raw)) return fail("message is not an object");
  if (raw.version !== SCHEMA_VERSION)
    return fail("unsupported message version");
  const { messageId, contextId, from, to, topic, parts } = raw;
  if (typeof messageId !== "string" || messageId.length === 0) {
    return fail("message id is missing");
  }
  if (raw.role !== "agent") return fail("message role is not agent");
  if (!isSafeId(from)) return fail("message sender is not a safe id");
  if (to !== "*" && !isSafeId(to))
    return fail("message recipient is not valid");
  if (typeof topic !== "string") return fail("message topic is missing");
  if (!isFiniteNumber(raw.sentAt)) return fail("message sentAt is not a time");
  if (contextId !== undefined && typeof contextId !== "string") {
    return fail("message contextId is not a string");
  }
  if (!Array.isArray(parts) || parts.length === 0) {
    return fail("message has no parts");
  }
  const texts: { text: string }[] = [];
  for (const part of parts as unknown[]) {
    if (!isRecord(part) || typeof part.text !== "string") {
      return fail("message part has no text");
    }
    texts.push({ text: part.text });
  }
  return {
    ok: true,
    value: {
      version: SCHEMA_VERSION,
      messageId,
      ...(contextId === undefined ? {} : { contextId }),
      role: "agent",
      parts: texts,
      from,
      to,
      topic,
      sentAt: raw.sentAt,
    },
  };
}

/** `accept`, `hold` or `refuse`, or null for any other word. */
export const parseInbound = (value: string): Inbound | null =>
  INBOUND_MODES.find((mode) => mode === value) ?? null;

/** A count or a duration in a wake file: a whole number, not negative. */
const isCount = (value: unknown): value is number =>
  isFiniteNumber(value) && Number.isInteger(value) && value >= 0;

/** At most this many wake records are read: the hour cap never needs more, and a padded file stays cheap. */
const MAX_WAKE_RECORDS = 1000;

/** Parse `JSON.parse` output into a session's wake state (`wake/<id>.json`). */
export function parseWakeState(raw: unknown): Parsed<WakeState> {
  if (!isRecord(raw)) return fail("wake state is not an object");
  if (raw.version !== SCHEMA_VERSION) return fail("unsupported wake version");
  const { caps, wakes } = raw;
  if (
    !isRecord(caps) ||
    !isCount(caps.maxPerHour) ||
    !isCount(caps.maxPerPeer) ||
    !isCount(caps.minGapMs)
  ) {
    return fail("wake caps are not counts");
  }
  if (!Array.isArray(wakes) || wakes.length > MAX_WAKE_RECORDS) {
    return fail("wake records are not a list");
  }
  const records: WakeRecord[] = [];
  for (const wake of wakes as unknown[]) {
    if (!isRecord(wake) || !isFiniteNumber(wake.at)) {
      return fail("wake record has no time");
    }
    if (!Array.isArray(wake.from) || !wake.from.every(isSafeId)) {
      return fail("wake record senders are not ids");
    }
    records.push({ at: wake.at, from: [...wake.from] });
  }
  const parsedCaps: WakeCaps = {
    maxPerHour: caps.maxPerHour,
    maxPerPeer: caps.maxPerPeer,
    minGapMs: caps.minGapMs,
  };
  return {
    ok: true,
    value: { version: SCHEMA_VERSION, caps: parsedCaps, wakes: records },
  };
}

/** Parse `JSON.parse` output into a watcher lock (`wake/<id>.lock`). */
export function parseWakeLock(raw: unknown): Parsed<WakeLock> {
  if (!isRecord(raw)) return fail("wake lock is not an object");
  if (raw.version !== SCHEMA_VERSION) return fail("unsupported lock version");
  const { pid, pidStartedAt } = raw;
  if (!isFiniteNumber(pid) || !Number.isInteger(pid) || pid < 1) {
    return fail("wake lock pid is not a process id");
  }
  if (pidStartedAt !== null && !isFiniteNumber(pidStartedAt)) {
    return fail("wake lock pidStartedAt is not a time");
  }
  return { ok: true, value: { version: SCHEMA_VERSION, pid, pidStartedAt } };
}
