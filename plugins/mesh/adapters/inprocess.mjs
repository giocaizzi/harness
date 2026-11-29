// The session lifecycle for hosts that run the extension inside their own process (opencode, pi, OMP): one registry
// entry per process, whose pid is this process, joined when the host says the session started and removed when it
// ends or the process exits (a closed terminal, a crash of the host's own shutdown path).
import { cliCommand, openMesh } from "../runtime/create.mjs";
import { joinMesh } from "../runtime/join.mjs";
const loadLive = () => {
    const opened = openMesh({ cli: cliCommand() });
    return opened.ok ? opened.value : null;
};
export class InProcessSession {
    harness;
    host = null;
    sessionId = null;
    key = null;
    load;
    pid;
    onExit;
    off;
    constructor(harness, deps = {}) {
        this.harness = harness;
        this.load = deps.load ?? loadLive;
        this.pid = deps.pid ?? process.pid;
        this.onExit = deps.onExit ?? ((callback) => process.once("exit", callback));
        this.off = (deps.env ?? process.env).HARNESS_MESH === "off";
    }
    /** The registry id once joined. */
    get id() {
        return this.sessionId;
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
    /** Leave the mesh: remove the entry and the inbox. Never throws. */
    end() {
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
