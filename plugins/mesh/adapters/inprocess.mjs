// The session lifecycle for hosts that run the extension inside their own process (opencode, pi, OMP): one registry
// entry per process, whose pid is this process, joined when the host says the session started and removed when it
// ends or the process exits (a closed terminal, a crash of the host's own shutdown path). A host that can start a turn
// by itself (pi, OMP) also arms a wake: an inbox watcher in this process that hands direct mail to the host.
import { wakeCapsFrom, wakeEnabled } from "../core/wake.mjs";
import { cliCommand, openMesh } from "../runtime/create.mjs";
import { joinMesh } from "../runtime/join.mjs";
import { Waker } from "../runtime/waker.mjs";
const loadLive = () => {
    const opened = openMesh({ cli: cliCommand() });
    return opened.ok ? opened.value : null;
};
export class InProcessSession {
    harness;
    deps;
    host = null;
    sessionId = null;
    key = null;
    waker = null;
    load;
    pid;
    onExit;
    env;
    off;
    constructor(harness, deps = {}) {
        this.harness = harness;
        this.deps = deps;
        this.load = deps.load ?? loadLive;
        this.pid = deps.pid ?? process.pid;
        this.onExit = deps.onExit ?? ((callback) => process.once("exit", callback));
        this.env = deps.env ?? process.env;
        this.off = this.env.HARNESS_MESH === "off";
    }
    /** The registry id once joined. */
    get id() {
        return this.sessionId;
    }
    /** Whether an inbox watcher is running for this session. */
    get waking() {
        return this.waker?.running ?? false;
    }
    /** Join the mesh; a second call refreshes the working directory. Never throws. */
    start(cwd) {
        if (this.off)
            return;
        try {
            this.host ??= this.load();
            if (this.host === null)
                return;
            const { probe } = this.host;
            // One key for the life of the process, so a second start refreshes the entry instead of adding another.
            this.key ??= `${String(this.pid)}:${String(probe(this.pid).startedAt ?? Date.now())}`;
            const entry = joinMesh(this.host, {
                harness: this.harness,
                key: this.key,
                pid: this.pid,
                cwd,
            });
            if (this.sessionId === null) {
                this.onExit(() => {
                    this.end();
                });
            }
            this.sessionId = entry.id;
        }
        catch {
            // a mesh that cannot start leaves the session exactly as it was
        }
    }
    /**
     * Watch the inbox and wake the host on direct mail, inside the caps. Off with `HARNESS_MESH_WAKE=off`; a second
     * call keeps the watcher that runs. Never throws.
     */
    armWake(target) {
        if (!wakeEnabled(this.env) || this.waker?.running === true)
            return;
        try {
            if (this.host === null || this.sessionId === null)
                return;
            this.waker = new Waker({
                ...this.deps.waker,
                mesh: this.host.mesh,
                store: this.host.store,
                id: this.sessionId,
                caps: wakeCapsFrom(this.env),
                deliver: target.deliver,
                canWake: target.canWake,
            });
            this.waker.start();
        }
        catch {
            this.waker = null;
        }
    }
    /** Leave the mesh: stop the watcher, remove the entry and the inbox. Never throws. */
    end() {
        this.waker?.stop();
        this.waker = null;
        try {
            if (this.host !== null && this.sessionId !== null) {
                this.host.mesh.deregister(this.sessionId);
            }
        }
        catch {
            // nothing to clean up that a sweep will not
        }
        this.sessionId = null;
    }
    /** Mail for the session as context text, or "" for none. Never throws. */
    receive(trigger) {
        try {
            if (this.host === null || this.sessionId === null)
                return "";
            return this.host.mesh.receive(this.sessionId, trigger).text;
        }
        catch {
            return "";
        }
    }
}
