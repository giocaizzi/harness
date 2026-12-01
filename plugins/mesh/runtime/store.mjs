// The mesh directory: the only module that touches its files. Layout under the root:
//   sessions/<id>.json          one registry entry per live session, written whole and renamed into place
//   inbox/<id>/<ts>-<seq>-<from>.json   mail for that session, one file per message (Maildir style)
// Every write goes to a temp file in the same directory and is renamed over its name, so a reader sees a whole file
// or none. Delivery is at most once: a drain reads a message and removes it, and a message another drain already
// took is skipped.
import { chmodSync, linkSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync, } from "node:fs";
import { dirname, join } from "node:path";
import { isMessageFile, messageFileName, parseMessageName, } from "../core/ids.mjs";
import { admit, takeCount, textOf } from "../core/policy.mjs";
import { parseEntry, parseMessage, parseWakeLock, parseWakeState, } from "../core/schema.mjs";
import { DEFAULT_LIMITS, } from "../core/types.mjs";
const unavailable = (error) => ({
    ok: false,
    reason: "unavailable",
    detail: error instanceof Error ? error.message : String(error),
});
const MAX_FILE_BYTES = 64 * 1024;
const STRAY_TEMP_MS = 60_000;
const isCode = (error, code) => typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === code;
/** The uid of this process, or null where files have no owners (Windows). */
export const currentUid = () => typeof process.getuid === "function" ? process.getuid() : null;
export class MeshStore {
    root;
    sessionsDir;
    inboxDir;
    wakeDir;
    limits;
    now;
    constructor(root, options) {
        this.root = root;
        this.sessionsDir = join(root, "sessions");
        this.inboxDir = join(root, "inbox");
        this.wakeDir = join(root, "wake");
        this.limits = options.limits ?? DEFAULT_LIMITS;
        this.now = options.now ?? Date.now;
    }
    /**
     * Open the store, creating the directory private (0700). A root that is a link, not a directory, or owned by
     * another user is refused: its files are not ours to read, and a hostile directory could feed a session text.
     */
    static open(root, options = {}) {
        const uid = options.uid === undefined ? currentUid() : options.uid;
        try {
            const store = new MeshStore(root, options);
            mkdirSync(root, { recursive: true, mode: 0o700 });
            for (const dir of [
                root,
                store.sessionsDir,
                store.inboxDir,
                store.wakeDir,
            ]) {
                if (dir !== root)
                    mkdirSync(dir, { recursive: true, mode: 0o700 });
                const st = lstatSync(dir);
                if (st.isSymbolicLink() || !st.isDirectory()) {
                    return {
                        ok: false,
                        reason: "unsafe-dir",
                        detail: `${dir} is not a plain directory`,
                    };
                }
                if (uid !== null && st.uid !== uid) {
                    return {
                        ok: false,
                        reason: "unsafe-dir",
                        detail: `${dir} is owned by another user`,
                    };
                }
                if (uid !== null && (st.mode & 0o077) !== 0)
                    chmodSync(dir, 0o700);
            }
            return { ok: true, value: store };
        }
        catch (error) {
            return unavailable(error);
        }
    }
    // ---- registry ----
    entryFile(id) {
        return join(this.sessionsDir, `${id}.json`);
    }
    /** Write `entry` whole (temp file, then rename). */
    writeEntry(entry) {
        this.atomicWrite(this.entryFile(entry.id), JSON.stringify(entry, null, 2));
    }
    readEntry(id) {
        return this.readJson(this.entryFile(id), (raw) => {
            const parsed = parseEntry(raw);
            // An entry belongs to the file that holds it: another id inside is a forgery or a copy, never a session.
            return parsed.ok && parsed.value.id === id ? parsed.value : null;
        });
    }
    /** Every readable entry; a malformed file is skipped (a sweep removes it once it is old). */
    entries() {
        const found = [];
        for (const name of this.list(this.sessionsDir)) {
            if (!name.endsWith(".json") || name.startsWith("."))
                continue;
            const entry = this.readEntry(name.slice(0, -5));
            if (entry !== null)
                found.push(entry);
        }
        return found.sort((a, b) => a.startedAt - b.startedAt || a.id.localeCompare(b.id));
    }
    /** Remove a session's entry, then its inbox and its wake files. */
    removeSession(id) {
        rmSync(this.entryFile(id), { force: true });
        rmSync(join(this.inboxDir, id), { recursive: true, force: true });
        rmSync(this.wakeFile(id), { force: true });
        rmSync(this.lockFile(id), { force: true });
    }
    /**
     * Remove what no session owns: the entries `isLive` rejects, inboxes without an entry, malformed or temp files
     * that are old. Returns the removed session ids.
     */
    sweep(isLive) {
        const removed = [];
        const kept = new Set();
        for (const entry of this.entries()) {
            if (isLive(entry)) {
                kept.add(entry.id);
            }
            else {
                this.removeSession(entry.id);
                removed.push(entry.id);
            }
        }
        for (const name of this.list(this.sessionsDir)) {
            const file = join(this.sessionsDir, name);
            const stale = name.startsWith(".") || !kept.has(name.slice(0, -5));
            if (stale && this.olderThan(file, STRAY_TEMP_MS))
                rmSync(file, { force: true });
        }
        for (const name of this.list(this.inboxDir)) {
            const dir = this.inboxOf(name);
            if (kept.has(name)) {
                for (const file of this.list(dir)) {
                    if (file.startsWith(".tmp-") &&
                        this.olderThan(join(dir, file), STRAY_TEMP_MS))
                        rmSync(join(dir, file), { force: true });
                }
                // A session that registered after this sweep listed the entries has a fresh inbox: leave it a grace period.
            }
            else if (this.olderThan(dir, STRAY_TEMP_MS)) {
                rmSync(dir, { recursive: true, force: true });
            }
        }
        // Wake files of a session that is gone (`<id>.json`, `<id>.lock`, a temp file), once they are old.
        for (const name of this.list(this.wakeDir)) {
            const id = name.replace(/\.(json|lock)$/, "");
            const file = join(this.wakeDir, name);
            if ((name.startsWith(".") || !kept.has(id)) &&
                this.olderThan(file, STRAY_TEMP_MS))
                rmSync(file, { force: true });
        }
        return removed;
    }
    // ---- mail ----
    inboxOf(id) {
        return join(this.inboxDir, id);
    }
    /** The names of a session's pending messages, oldest first. */
    pending(id) {
        return this.list(this.inboxOf(id)).filter(isMessageFile).sort();
    }
    /**
     * Put `message` in `to`'s inbox, if the policy allows: the oldest pending messages go when the inbox is full.
     * The recipient must have an entry (a session that has left has no inbox to fill).
     */
    deliver(to, message, seq) {
        if (this.readEntry(to) === null)
            return { ok: false, reason: "gone" };
        const dir = this.inboxOf(to);
        try {
            mkdirSync(dir, { recursive: true, mode: 0o700 });
            const names = this.pending(to);
            const pending = names.flatMap((name) => {
                const info = parseMessageName(name);
                return info === null ? [] : [info];
            });
            const text = textOf(message);
            const verdict = admit(this.limits, pending, message.from, text, this.now());
            if (!verdict.ok)
                return { ok: false, reason: verdict.reason };
            for (const name of names.slice(0, verdict.drop))
                rmSync(join(dir, name), { force: true });
            const name = messageFileName(message.sentAt, seq, message.from);
            this.atomicWrite(join(dir, name), JSON.stringify(message));
            return { ok: true, value: message.messageId };
        }
        catch (error) {
            return unavailable(error);
        }
    }
    /**
     * Take the oldest pending messages inside the delivery budget and remove them. A file that is not a message
     * (unreadable, malformed, too large) is removed unread: it can never be delivered and would block the queue.
     */
    drain(id) {
        const dir = this.inboxOf(id);
        const parsed = [];
        for (const name of this.pending(id)) {
            const file = join(dir, name);
            const message = this.readJson(file, (raw) => {
                const result = parseMessage(raw);
                return result.ok ? result.value : null;
            });
            if (message === null) {
                rmSync(file, { force: true });
            }
            else {
                parsed.push({ file, message });
            }
        }
        const count = takeCount(this.limits, parsed.map((item) => item.message));
        const taken = [];
        for (const { file, message } of parsed.slice(0, count)) {
            try {
                rmSync(file); // a drain that lost the race for this file gets ENOENT and skips it
                taken.push(message);
            }
            catch (error) {
                if (!isCode(error, "ENOENT"))
                    throw error;
            }
        }
        return { messages: taken, remaining: parsed.length - count };
    }
    /** Remove every pending message of a session; returns how many. */
    discard(id) {
        const names = this.pending(id);
        for (const name of names)
            rmSync(join(this.inboxOf(id), name), { force: true });
        return names.length;
    }
    /** The messages pending for a session, oldest first, left in place; an unreadable file is skipped. */
    peek(id) {
        const dir = this.inboxOf(id);
        return this.pending(id).flatMap((name) => {
            const message = this.readJson(join(dir, name), (raw) => {
                const result = parseMessage(raw);
                return result.ok ? result.value : null;
            });
            return message === null ? [] : [message];
        });
    }
    /** A session's inbox directory, created (0700) when missing, so a watcher has something to watch. */
    ensureInbox(id) {
        const dir = this.inboxOf(id);
        mkdirSync(dir, { recursive: true, mode: 0o700 });
        return dir;
    }
    // ---- wake ----
    wakeFile(id) {
        return join(this.wakeDir, `${id}.json`);
    }
    lockFile(id) {
        return join(this.wakeDir, `${id}.lock`);
    }
    /** The session's wake state, or null when missing or malformed (a bad file never blocks a wake decision). */
    readWake(id) {
        return this.readJson(this.wakeFile(id), (raw) => {
            const parsed = parseWakeState(raw);
            return parsed.ok ? parsed.value : null;
        });
    }
    writeWake(id, state) {
        this.atomicWrite(this.wakeFile(id), JSON.stringify(state));
    }
    /**
     * Take the session's watcher lock for `holder`: true when taken, false when a live watcher holds it. A lock whose
     * holder `isLive` rejects, or that does not parse, is stale and replaced. The file is written whole and linked into
     * place, so the claim is atomic and a reader never sees half a lock. A stale lock is moved aside with one rename
     * and checked after the move: if what was moved is not the lock judged stale (another watcher replaced it in
     * between), it is linked back, so two watchers racing over one stale lock never both hold it.
     */
    lockWake(id, holder, isLive) {
        const file = this.lockFile(id);
        const scratch = () => join(this.wakeDir, `.tmp-${String(process.pid)}-${Math.random().toString(16).slice(2, 10)}`);
        for (let attempt = 0; attempt < 3; attempt++) {
            const tmp = scratch();
            try {
                writeFileSync(tmp, JSON.stringify(holder), { mode: 0o600 });
                linkSync(tmp, file);
                return true;
            }
            catch (error) {
                if (!isCode(error, "EEXIST"))
                    throw error;
            }
            finally {
                rmSync(tmp, { force: true });
            }
            const seen = this.lockText(file);
            const current = this.readLock(id);
            if (current !== null && isLive(current))
                return false;
            const aside = scratch();
            try {
                renameSync(file, aside);
            }
            catch (error) {
                if (!isCode(error, "ENOENT"))
                    throw error;
                continue;
            }
            try {
                if (this.lockText(aside) !== seen) {
                    // Not the lock judged stale: put it back (unless yet another watcher took the name meanwhile).
                    try {
                        linkSync(aside, file);
                    }
                    catch (error) {
                        if (!isCode(error, "EEXIST"))
                            throw error;
                    }
                }
            }
            finally {
                rmSync(aside, { force: true });
            }
        }
        return false;
    }
    /** A lock file's content, normalised, for comparing a lock before and after a move (null when unreadable). */
    lockText(file) {
        return this.readJson(file, (raw) => JSON.stringify(raw));
    }
    /** The lock's holder, or null when there is none or it is unreadable. */
    readLock(id) {
        return this.readJson(this.lockFile(id), (raw) => {
            const parsed = parseWakeLock(raw);
            return parsed.ok ? parsed.value : null;
        });
    }
    /** Release the lock if `pid` still holds it (a watcher judged stale may have been replaced). */
    unlockWake(id, pid) {
        if (this.readLock(id)?.pid === pid)
            rmSync(this.lockFile(id), { force: true });
    }
    // ---- files ----
    list(dir) {
        try {
            return readdirSync(dir);
        }
        catch {
            return [];
        }
    }
    olderThan(file, ms) {
        try {
            return this.now() - statSync(file).mtimeMs > ms;
        }
        catch {
            return false;
        }
    }
    /** The value `pick` makes of a JSON file, or null when it is missing, not a regular file, large or unreadable. */
    readJson(file, pick) {
        try {
            const st = lstatSync(file);
            if (!st.isFile() || st.size > MAX_FILE_BYTES)
                return null;
            return pick(JSON.parse(readFileSync(file, "utf8")));
        }
        catch {
            return null;
        }
    }
    atomicWrite(file, text) {
        const tmp = join(dirname(file), `.tmp-${String(process.pid)}-${Math.random().toString(16).slice(2, 10)}`);
        try {
            writeFileSync(tmp, text, { mode: 0o600 });
            renameSync(tmp, file);
        }
        catch (error) {
            rmSync(tmp, { force: true });
            throw error;
        }
    }
}
