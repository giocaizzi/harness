// The mesh's use-cases: register a session, find peers, send, broadcast, receive. It owns no files (the store does)
// and no processes (the probe does); the clock and ids come in through the constructor, so every path is testable.
import { randomBytes, randomUUID } from "node:crypto";
import { formatDelivery, formatHeld } from "../core/format.mjs";
import { defaultName } from "../core/ids.mjs";
import { isLive } from "../core/liveness.mjs";
import { resolveTarget } from "../core/resolve.mjs";
import { isSafeId, isValidName } from "../core/schema.mjs";
import { matchesTopic, topicFilter, } from "../core/topic.mjs";
import { SCHEMA_VERSION, } from "../core/types.mjs";
import { afterWake, decideWake, formatWake, wakeLimited, } from "../core/wake.mjs";
export class Mesh {
    store;
    probe;
    channel;
    cli;
    now;
    newId;
    newSeq;
    constructor(deps) {
        this.store = deps.store;
        this.probe = deps.probe;
        this.channel = deps.channel ?? {
            deliver: (peer, message, seq) => this.store.deliver(peer.id, message, seq),
        };
        this.cli = deps.cli;
        this.now = deps.now ?? Date.now;
        this.newId = deps.newId ?? randomUUID;
        this.newSeq = deps.newSeq ?? (() => randomBytes(3).toString("hex"));
    }
    alive = (entry) => isLive(entry, this.probe(entry.pid));
    /** Remove the entries of dead sessions; returns their ids. Any reader may call it. */
    sweep() {
        return this.store.sweep(this.alive);
    }
    /** Live sessions, dead ones swept first. */
    live() {
        this.sweep();
        return this.store.entries();
    }
    /** Register or refresh a session. A refresh keeps the start time, a rename and the inbound mode. */
    register(info) {
        this.sweep();
        const before = this.store.readEntry(info.id);
        const now = this.now();
        const description = info.description ?? before?.description;
        const entry = {
            version: SCHEMA_VERSION,
            id: info.id,
            name: before?.name ??
                this.freeName(info.name ?? defaultName(info.harness, info.repo, info.cwd), info.id),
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
    hasSession(id) {
        return this.store.readEntry(id) !== null;
    }
    /** Remove a session and its inbox. */
    deregister(id) {
        if (isSafeId(id))
            this.store.removeSession(id);
    }
    /** A display name no live session holds: `base`, else `base-2`, `base-3`. */
    freeName(base, selfId) {
        const taken = new Set(this.store
            .entries()
            .filter((e) => e.id !== selfId)
            .map((e) => e.name.toLowerCase()));
        let name = base;
        for (let n = 2; taken.has(name.toLowerCase()); n++)
            name = `${base}-${String(n)}`;
        return name;
    }
    rename(id, name) {
        const entry = this.store.readEntry(id);
        if (entry === null)
            return { ok: false, reason: "this session is not registered" };
        if (!isValidName(name)) {
            return {
                ok: false,
                reason: "a name is 1-48 characters of a-z, 0-9, dot, dash and underscore",
            };
        }
        const clash = this.store
            .entries()
            .some((e) => e.id !== id && e.name.toLowerCase() === name);
        if (clash)
            return { ok: false, reason: `the name ${name} is taken` };
        const next = { ...entry, name, updatedAt: this.now() };
        this.store.writeEntry(next);
        return { ok: true, entry: next };
    }
    setInbound(id, inbound) {
        const entry = this.store.readEntry(id);
        if (entry === null)
            return null;
        const next = { ...entry, inbound, updatedAt: this.now() };
        this.store.writeEntry(next);
        return next;
    }
    put(from, peer, draft) {
        if (peer.inbound === "refuse")
            return { ok: false, reason: "refused" };
        const message = {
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
    send(fromId, query, text, contextId) {
        const from = this.store.readEntry(fromId);
        if (from === null)
            return { ok: false, reason: "no-sender" };
        const everyone = this.live();
        const target = resolveTarget(everyone.filter((entry) => entry.id !== fromId), query);
        if (target.kind === "ambiguous") {
            return { ok: false, reason: "ambiguous", candidates: target.candidates };
        }
        if (target.kind === "none") {
            const me = resolveTarget(everyone, query);
            return {
                ok: false,
                reason: me.kind === "found" && me.entry.id === fromId ? "self" : "no-target",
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
                wakeLimited: wakeLimited(this.store.readWake(sent.to.id), fromId, this.now()),
            }
            : sent;
    }
    /** Fan `text` out to every live peer the filter matches: a message copy in each inbox, no shared state. */
    broadcast(fromId, text, request = {}) {
        const from = this.store.readEntry(fromId);
        if (from === null)
            return { ok: false, reason: "no-sender" };
        const filter = topicFilter(from, request);
        const outcome = {
            ok: true,
            filter,
            sent: [],
            skipped: [],
        };
        for (const peer of this.live()) {
            if (peer.id === fromId || !matchesTopic(peer, filter))
                continue;
            const sent = this.put(from, peer, { to: "*", topic: filter, text });
            if (sent.ok) {
                outcome.sent.push(peer);
            }
            else {
                outcome.skipped.push({ peer, reason: sent.reason });
            }
        }
        return outcome;
    }
    senderOf = (id) => this.store.readEntry(id) ?? undefined;
    /**
     * What a session reads from its inbox now, as context text ("" for nothing to say). `accept` delivers; `hold`
     * keeps the mail and, on a prompt, says how many are waiting; `refuse` drops whatever arrived. `read` is the
     * agent asking, so it delivers in any mode but refuse.
     */
    receive(id, trigger) {
        const entry = this.store.readEntry(id);
        if (entry === null)
            return { text: "", count: 0 };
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
    wakeVerdict(id, caps) {
        const entry = this.store.readEntry(id);
        if (entry === null)
            return { wake: false, reason: "gone" };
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
    wake(id, caps) {
        const verdict = this.wakeVerdict(id, caps);
        if (!verdict.wake)
            return { text: "", verdict };
        const received = this.receive(id, "prompt");
        if (received.count === 0) {
            return { text: "", verdict: { wake: false, reason: "no-direct" } };
        }
        try {
            this.store.writeWake(id, afterWake(this.store.readWake(id), caps, verdict.from, this.now()));
        }
        catch {
            // an unrecorded wake only loosens the caps once; the mail must still reach the session
        }
        return { text: formatWake(received.text), verdict };
    }
}
