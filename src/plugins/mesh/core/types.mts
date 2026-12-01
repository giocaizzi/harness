// The mesh's shared vocabulary: the two file schemas (a registry entry and a message) and the policy limits.
// Pure data; nothing here touches the machine.

export const SCHEMA_VERSION = 1;

/** How a session treats mail from peers: deliver it, keep it for `mesh read`, or drop it. */
export type Inbound = "accept" | "hold" | "refuse";

export const INBOUND_MODES: readonly Inbound[] = ["accept", "hold", "refuse"];

/** `sessions/<id>.json`: shaped like an A2A Agent Card (identity, description, skills left out). */
export interface SessionEntry {
  version: typeof SCHEMA_VERSION;
  id: string;
  name: string;
  description?: string;
  harness: string;
  pid: number;
  /** Epoch ms the process started, to tell the session from a later process that reused its pid; null when unknown. */
  pidStartedAt: number | null;
  cwd: string;
  /**
   * The repository every worktree of it shares: the main checkout's root (the parent of the common `.git`), the
   * common directory of a bare repository, or null outside git.
   */
  repo: string | null;
  /** The git toplevel of `cwd`, the worktree the session works in; null outside git and in a bare repository. */
  worktree: string | null;
  branch: string | null;
  startedAt: number;
  updatedAt: number;
  inbound: Inbound;
}

/** `inbox/<id>/<ts>-<seq>-<from>.json`: shaped like an A2A Message (role, parts, ids). */
export interface MeshMessage {
  version: typeof SCHEMA_VERSION;
  messageId: string;
  contextId?: string;
  role: "agent";
  parts: { text: string }[];
  /** The sender's session id. */
  from: string;
  /** A session id, or `*` for a broadcast copy. */
  to: string;
  /** `direct`, or the filter a broadcast used (`repo:/x`, `*`). */
  topic: string;
  sentAt: number;
}

export interface Limits {
  /** Characters in one message body. */
  maxTextChars: number;
  /** Pending messages in one inbox; the oldest is dropped past it. */
  maxInbox: number;
  /** Pending messages from one sender in one inbox inside `rateWindowMs`. */
  maxPerSender: number;
  rateWindowMs: number;
  /** Messages and characters one drain injects; the rest stay pending for the next. */
  maxDeliverMessages: number;
  maxDeliverChars: number;
}

export const DEFAULT_LIMITS: Limits = {
  maxTextChars: 4000,
  maxInbox: 50,
  maxPerSender: 10,
  rateWindowMs: 60_000,
  maxDeliverMessages: 10,
  maxDeliverChars: 8000,
};

/** How often a session may be woken by peer mail: per rolling hour, per peer per hour, and the gap between two. */
export interface WakeCaps {
  maxPerHour: number;
  maxPerPeer: number;
  minGapMs: number;
}

export const DEFAULT_WAKE_CAPS: WakeCaps = {
  maxPerHour: 6,
  maxPerPeer: 3,
  minGapMs: 60_000,
};

/** One wake: when, and the senders whose direct mail caused it. */
export interface WakeRecord {
  at: number;
  from: string[];
}

/** `wake/<id>.json`: the wakes of the last hour and the caps the session's watcher applies. */
export interface WakeState {
  version: typeof SCHEMA_VERSION;
  caps: WakeCaps;
  wakes: WakeRecord[];
}

/** `wake/<id>.lock`: the one watcher process of a command-hook session. */
export interface WakeLock {
  version: typeof SCHEMA_VERSION;
  pid: number;
  pidStartedAt: number | null;
}

export type Parsed<T> = { ok: true; value: T } | { ok: false; error: string };
