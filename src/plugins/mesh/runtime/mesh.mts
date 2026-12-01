// The mesh's use-cases: register a session, find peers, send, broadcast, receive. It owns no files (the store does)
// and no processes (the probe does); the clock and ids come in through the constructor, so every path is testable.

import { randomBytes, randomUUID } from "node:crypto";

import { formatDelivery, formatHeld, type Sender } from "../core/format.mjs";
import { defaultName } from "../core/ids.mjs";
import { isLive } from "../core/liveness.mjs";
import { resolveTarget } from "../core/resolve.mjs";
import { isSafeId, isValidName } from "../core/schema.mjs";
import {
  matchesTopic,
  topicFilter,
  type TopicRequest,
} from "../core/topic.mjs";
import {
  SCHEMA_VERSION,
  type Inbound,
  type MeshMessage,
  type SessionEntry,
  type WakeCaps,
} from "../core/types.mjs";
import {
  afterWake,
  decideWake,
  formatWake,
  wakeLimited,
  type WakeVerdict,
} from "../core/wake.mjs";
import type { Probe } from "./process.mjs";
import type { MeshStore, StoreFailure, StoreResult } from "./store.mjs";

/**
 * How one message reaches one peer. The mesh declares what it needs; the shared inbox directory is the only
 * implementation in v1 (`MeshStore`). A faster path (a harness's own socket, an in-process queue) implements this and
 * is passed as `MeshDeps.channel`, with no change to the use-cases.
 */
export interface DeliveryChannel {
  deliver: (
    peer: SessionEntry,
    message: MeshMessage,
    seq: string,
  ) => StoreResult<string>;
}

export interface MeshDeps {
  store: MeshStore;
  probe: Probe;
  channel?: DeliveryChannel;
  /** The command a reply is sent with, shown to the agent in delivered mail. */
  cli: string;
  now?: () => number;
  newId?: () => string;
  newSeq?: () => string;
}

export interface Registration {
  id: string;
  harness: string;
  pid: number;
  pidStartedAt: number | null;
  cwd: string;
  repo: string | null;
  worktree: string | null;
  branch: string | null;
  name?: string;
  description?: string;
}

export type SendFailure =
  StoreFailure | "no-sender" | "no-target" | "ambiguous" | "refused" | "self";

export type SendOutcome =
  | {
      ok: true;
      to: SessionEntry;
      messageId: string;
      /** The recipient's wake caps are spent for this sender: the message waits for its next prompt or tool call. */
      wakeLimited: boolean;
    }
  | {
      ok: false;
      reason: SendFailure;
      detail?: string;
      candidates?: SessionEntry[];
    };

/** What `send` and `broadcast` put in a message besides who it is from. */
interface Draft {
  to: string;
  topic: string;
  text: string;
  contextId?: string | undefined;
}

export interface BroadcastOutcome {
  ok: true;
  filter: string;
  sent: SessionEntry[];
  /** Peers the filter matched that took nothing: refusing, rate limited or gone. */
  skipped: { peer: SessionEntry; reason: SendFailure }[];
}

/** Whether a session is woken now; `gone` when it has no entry. */
export type WakeOutcome = WakeVerdict | { wake: false; reason: "gone" };

/** How a drain was triggered: a new prompt, a tool boundary, or the agent asking (`mesh read`). */
export type DrainTrigger = "prompt" | "tool" | "read";

export class Mesh {
  private readonly store: MeshStore;
  private readonly probe: Probe;
  private readonly channel: DeliveryChannel;
  private readonly cli: string;
  private readonly now: () => number;
  private readonly newId: () => string;
  private readonly newSeq: () => string;

  constructor(deps: MeshDeps) {
    this.store = deps.store;
    this.probe = deps.probe;
    this.channel = deps.channel ?? {
      deliver: (peer, message, seq) =>
        this.store.deliver(peer.id, message, seq),
    };
    this.cli = deps.cli;
    this.now = deps.now ?? Date.now;
    this.newId = deps.newId ?? randomUUID;
    this.newSeq = deps.newSeq ?? (() => randomBytes(3).toString("hex"));
  }

  private alive = (entry: SessionEntry): boolean =>
    isLive(entry, this.probe(entry.pid));

  /** Remove the entries of dead sessions; returns their ids. Any reader may call it. */
  sweep(): string[] {
    return this.store.sweep(this.alive);
  }

  /** Live sessions, dead ones swept first. */
  live(): SessionEntry[] {
    this.sweep();
    return this.store.entries();
  }

  /** Register or refresh a session. A refresh keeps the start time, a rename and the inbound mode. */
  register(info: Registration): SessionEntry {
    this.sweep();
    const before = this.store.readEntry(info.id);
    const now = this.now();
    const description = info.description ?? before?.description;
    const entry: SessionEntry = {
      version: SCHEMA_VERSION,
      id: info.id,
      name:
        before?.name ??
        this.freeName(
          info.name ?? defaultName(info.harness, info.repo, info.cwd),
          info.id,
        ),
      ...(description === undefined ? {} : { description }),
      harness: info.harness,
      pid: info.pid,
      pidStartedAt: info.pidStartedAt,
      cwd: info.cwd,
      repo: info.repo,
      worktree: info.worktree,
      branch: info.branch,
      startedAt: before?.startedAt ?? now,
      updatedAt: now,
      inbound: before?.inbound ?? "accept",
    };
    this.store.writeEntry(entry);
    return entry;
  }

  /** Whether `id` has a registry entry. */
  hasSession(id: string): boolean {
    return this.store.readEntry(id) !== null;
  }

  /** Remove a session and its inbox. */
  deregister(id: string): void {
    if (isSafeId(id)) this.store.removeSession(id);
  }

  /** A display name no live session holds: `base`, else `base-2`, `base-3`. */
  private freeName(base: string, selfId: string): string {
    const taken = new Set(
      this.store
        .entries()
        .filter((e) => e.id !== selfId)
        .map((e) => e.name.toLowerCase()),
    );
    let name = base;
    for (let n = 2; taken.has(name.toLowerCase()); n++)
      name = `${base}-${String(n)}`;
    return name;
  }

  rename(
    id: string,
    name: string,
  ): { ok: true; entry: SessionEntry } | { ok: false; reason: string } {
    const entry = this.store.readEntry(id);
    if (entry === null)
      return { ok: false, reason: "this session is not registered" };
    if (!isValidName(name)) {
      return {
        ok: false,
        reason:
          "a name is 1-48 characters of a-z, 0-9, dot, dash and underscore",
      };
    }
    const clash = this.store
      .entries()
      .some((e) => e.id !== id && e.name.toLowerCase() === name);
    if (clash) return { ok: false, reason: `the name ${name} is taken` };
    const next = { ...entry, name, updatedAt: this.now() };
    this.store.writeEntry(next);
    return { ok: true, entry: next };
  }

  setInbound(id: string, inbound: Inbound): SessionEntry | null {
    const entry = this.store.readEntry(id);
    if (entry === null) return null;
    const next = { ...entry, inbound, updatedAt: this.now() };
    this.store.writeEntry(next);
    return next;
  }

  private put(
    from: SessionEntry,
    peer: SessionEntry,
    draft: Draft,
  ): SendOutcome {
    if (peer.inbound === "refuse") return { ok: false, reason: "refused" };
    const message: MeshMessage = {
      version: SCHEMA_VERSION,
      messageId: this.newId(),
      ...(draft.contextId === undefined ? {} : { contextId: draft.contextId }),
      role: "agent",
      parts: [{ text: draft.text }],
      from: from.id,
      to: draft.to,
      topic: draft.topic,
      sentAt: this.now(),
    };
    const result = this.channel.deliver(peer, message, this.newSeq());
    return result.ok
      ? { ok: true, to: peer, messageId: result.value, wakeLimited: false }
      : { ok: false, reason: result.reason, detail: result.detail };
  }

  /** Send `text` to the live peer `query` names (an id, a name or a unique id prefix). */
  send(
    fromId: string,
    query: string,
    text: string,
    contextId?: string,
  ): SendOutcome {
    const from = this.store.readEntry(fromId);
    if (from === null) return { ok: false, reason: "no-sender" };
    const everyone = this.live();
    const target = resolveTarget(
      everyone.filter((entry) => entry.id !== fromId),
      query,
    );
    if (target.kind === "ambiguous") {
      return { ok: false, reason: "ambiguous", candidates: target.candidates };
    }
    if (target.kind === "none") {
      const me = resolveTarget(everyone, query);
      return {
        ok: false,
        reason:
          me.kind === "found" && me.entry.id === fromId ? "self" : "no-target",
      };
    }
    const sent = this.put(from, target.entry, {
      to: target.entry.id,
      topic: "direct",
      text,
      contextId,
    });
    return sent.ok
      ? {
          ...sent,
          wakeLimited: wakeLimited(
            this.store.readWake(sent.to.id),
            fromId,
            this.now(),
          ),
        }
      : sent;
  }

  /** Fan `text` out to every live peer the filter matches: a message copy in each inbox, no shared state. */
  broadcast(
    fromId: string,
    text: string,
    request: TopicRequest = {},
  ): BroadcastOutcome | { ok: false; reason: SendFailure } {
    const from = this.store.readEntry(fromId);
    if (from === null) return { ok: false, reason: "no-sender" };
    const filter = topicFilter(from, request);
    const outcome: BroadcastOutcome = {
      ok: true,
      filter,
      sent: [],
      skipped: [],
    };
    for (const peer of this.live()) {
      if (peer.id === fromId || !matchesTopic(peer, filter)) continue;
      const sent = this.put(from, peer, { to: "*", topic: filter, text });
      if (sent.ok) {
        outcome.sent.push(peer);
      } else {
        outcome.skipped.push({ peer, reason: sent.reason });
      }
    }
    return outcome;
  }

  private readonly senderOf = (id: string): Sender | undefined =>
    this.store.readEntry(id) ?? undefined;

  /**
   * What a session reads from its inbox now, as context text ("" for nothing to say). `accept` delivers; `hold`
   * keeps the mail and, on a prompt, says how many are waiting; `refuse` drops whatever arrived. `read` is the
   * agent asking, so it delivers in any mode but refuse.
   */
  receive(id: string, trigger: DrainTrigger): { text: string; count: number } {
    const entry = this.store.readEntry(id);
    if (entry === null) return { text: "", count: 0 };
    if (entry.inbound === "refuse") {
      this.store.discard(id);
      return { text: "", count: 0 };
    }
    if (entry.inbound === "hold" && trigger !== "read") {
      const held = this.store.pending(id).length;
      return {
        text: trigger === "prompt" ? formatHeld(held, this.cli) : "",
        count: 0,
      };
    }
    const drained = this.store.drain(id);
    return {
      text: formatDelivery(drained.messages, {
        cli: this.cli,
        sender: this.senderOf,
        remaining: drained.remaining,
      }),
      count: drained.messages.length,
    };
  }

  /** Whether `id` should be woken now: its inbound mode, its pending mail and its wakes of the last hour decide. */
  wakeVerdict(id: string, caps: WakeCaps): WakeOutcome {
    const entry = this.store.readEntry(id);
    if (entry === null) return { wake: false, reason: "gone" };
    if (this.store.pending(id).length === 0) {
      return { wake: false, reason: "no-direct" };
    }
    return decideWake({
      inbound: entry.inbound,
      pending: this.store.peek(id),
      wakes: this.store.readWake(id)?.wakes ?? [],
      caps,
      now: this.now(),
    });
  }

  /**
   * Wake `id` when the caps allow: drain its mail as for a prompt and record the wake. The text is what the woken
   * session reads ("" when it is not woken). A wake that cannot be recorded still delivers: the mail is already taken.
   */
  wake(id: string, caps: WakeCaps): { text: string; verdict: WakeOutcome } {
    const verdict = this.wakeVerdict(id, caps);
    if (!verdict.wake) return { text: "", verdict };
    const received = this.receive(id, "prompt");
    if (received.count === 0) {
      return { text: "", verdict: { wake: false, reason: "no-direct" } };
    }
    try {
      this.store.writeWake(
        id,
        afterWake(this.store.readWake(id), caps, verdict.from, this.now()),
      );
    } catch {
      // an unrecorded wake only loosens the caps once; the mail must still reach the session
    }
    return { text: formatWake(received.text), verdict };
  }
}
