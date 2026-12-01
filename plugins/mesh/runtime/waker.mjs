// Watches one session's inbox and wakes the session when direct mail arrives and the caps allow. A change is seen by
// `fs.watch` on the inbox directory and, because `fs.watch` misses events on some file systems and platforms (network
// mounts, a directory replaced underneath it), by a slow poll too. Events are debounced, so a burst of messages is one
// check; a check never loops: it reads the inbox once and either wakes, waits for the gap to pass, or does nothing.
import { watch as fsWatch } from "node:fs";
const liveWatch = (dir, persistent, onChange) => fsWatch(dir, { persistent }, () => {
    onChange();
});
export const DEFAULT_DEBOUNCE_MS = 250;
export const DEFAULT_POLL_MS = 5000;
/** The longest delay `setTimeout` holds; a longer one fires after 1 ms. */
export const MAX_TIMER_MS = 2 ** 31 - 1;
export class Waker {
    options;
    watcher = null;
    poll = null;
    pending = null;
    retry = null;
    stopped = true;
    constructor(options) {
        this.options = options;
    }
    /** Start watching: an immediate check (mail may already wait), then on every change and every poll. Never throws. */
    start() {
        if (!this.stopped)
            return;
        this.stopped = false;
        const keep = this.options.keepAlive ?? false;
        try {
            const dir = this.options.store.ensureInbox(this.options.id);
            const watcher = (this.options.watch ?? liveWatch)(dir, keep, () => {
                this.soon();
            });
            // A watcher that fails (the directory removed under it) leaves the poll to carry on.
            watcher.on("error", () => {
                this.closeWatcher();
            });
            this.watcher = watcher;
        }
        catch {
            this.watcher = null;
        }
        this.poll = setInterval(() => {
            this.check();
        }, this.options.pollMs ?? DEFAULT_POLL_MS);
        if (!keep)
            this.poll.unref();
        this.check();
    }
    /** Stop watching; the timers go too. */
    stop(reason = "stopped") {
        if (this.stopped)
            return;
        this.stopped = true;
        this.closeWatcher();
        for (const timer of [this.poll, this.pending, this.retry]) {
            clearTimeout(timer ?? undefined);
        }
        this.poll = this.pending = this.retry = null;
        this.options.onStop?.(reason);
    }
    get running() {
        return !this.stopped;
    }
    /** Look at the inbox once and wake the session if it should be. Never throws. */
    check() {
        if (this.stopped)
            return;
        let outcome;
        try {
            if (this.options.alive !== undefined && !this.options.alive()) {
                this.stop("gone");
                return;
            }
            if (this.options.canWake !== undefined && !this.options.canWake())
                return;
            outcome = this.options.mesh.wake(this.options.id, this.options.caps);
        }
        catch {
            return;
        }
        const { text, verdict } = outcome;
        if (text !== "") {
            try {
                this.options.deliver(text);
            }
            catch {
                // the host refused the turn; the mail was taken, as a drain at a prompt would have
            }
            if (this.options.once === true)
                this.stop("woken");
            return;
        }
        if (!verdict.wake && verdict.reason === "gone") {
            this.stop("gone");
        }
        else if (!verdict.wake && verdict.retryAt !== undefined) {
            this.later(verdict.retryAt);
        }
    }
    soon() {
        if (this.stopped || this.pending !== null)
            return;
        this.pending = setTimeout(() => {
            this.pending = null;
            this.check();
        }, this.options.debounceMs ?? DEFAULT_DEBOUNCE_MS);
        if (!(this.options.keepAlive ?? false))
            this.pending.unref();
    }
    /**
     * One more check when the gap has passed, so mail that came inside it still wakes the session. The delay is capped
     * at what a timer can hold (Node turns a longer one into 1 ms); a capped timer just checks early and reschedules.
     */
    later(at) {
        clearTimeout(this.retry ?? undefined);
        this.retry = setTimeout(() => {
            this.retry = null;
            this.check();
        }, Math.min(MAX_TIMER_MS, Math.max(0, at - (this.options.now ?? Date.now)()) + 50));
        if (!(this.options.keepAlive ?? false))
            this.retry.unref();
    }
    closeWatcher() {
        try {
            this.watcher?.close();
        }
        catch {
            // already closed
        }
        this.watcher = null;
    }
}
