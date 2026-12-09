// Spawns `gh`, bounded: a call past its limit is killed with its whole process tree.
// POSIX: gh leads its own process group (detached), stopped with SIGTERM to the group and SIGKILL after 1 s.
// Windows: a `.cmd` shim runs through cmd.exe with every argument escaped for it, stopped with `taskkill /T /F`.
import { spawn, } from "node:child_process";
import { accessSync, constants, statSync } from "node:fs";
import { delimiter, join, normalize } from "node:path";
const TERM_GRACE_MS = 1000;
function terminateWindows(pid) {
    return new Promise((resolve) => {
        const kill = spawn("taskkill", ["/pid", String(pid), "/T", "/F"], {
            stdio: "ignore",
            windowsHide: true,
        });
        kill.on("error", resolve);
        kill.on("close", resolve);
    });
}
/** The first `gh` on PATH (on Windows, through PATHEXT), or undefined. */
export function findGh(env, platform) {
    const dirs = (env.PATH ?? "").split(delimiter).filter(Boolean);
    const exts = platform === "win32"
        ? (env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD").split(";").filter(Boolean)
        : [""];
    for (const dir of dirs) {
        for (const ext of exts) {
            const file = join(dir, `gh${ext}`);
            try {
                if (!statSync(file).isFile())
                    continue;
                if (platform !== "win32")
                    accessSync(file, constants.X_OK);
                return file;
            }
            catch {
                // not here
            }
        }
    }
    return undefined;
}
const META = /([()\][%!^"`<>&|;, *?])/g;
/** An argument for a cmd.exe shim, as cross-spawn escapes it (twice over: the shim re-parses `%*`). */
function cmdArgument(arg) {
    const quoted = `"${arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\*)$/, "$1$1")}"`;
    return quoted.replace(META, "^$1").replace(META, "^$1");
}
const alive = (pid, group) => {
    try {
        process.kill(group ? -pid : pid, 0);
        return true;
    }
    catch {
        return false;
    }
};
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
class GhProcesses {
    bin;
    platform;
    terminate;
    running = new Set();
    /** Set by stopAll: no gh call starts after it, so none can outlive the exit it precedes. */
    halted = false;
    constructor(bin, platform, terminate) {
        this.bin = bin;
        this.platform = platform;
        this.terminate = terminate;
    }
    command(args) {
        const stdio = ["ignore", "pipe", "pipe"];
        if (this.platform !== "win32") {
            return [this.bin, [...args], { detached: true, stdio }];
        }
        if (!/\.(cmd|bat)$/i.test(this.bin)) {
            return [this.bin, [...args], { stdio, windowsHide: true }];
        }
        const line = [
            normalize(this.bin).replace(META, "^$1"),
            ...args.map(cmdArgument),
        ].join(" ");
        return [
            "cmd.exe",
            ["/d", "/s", "/c", `"${line}"`],
            { stdio, windowsHide: true, windowsVerbatimArguments: true },
        ];
    }
    run(args, killAt, signal) {
        // After stopAll the process is exiting: a call the loop still makes never starts and never settles.
        if (this.halted)
            return new Promise(() => undefined);
        return new Promise((resolve) => {
            const [file, argv, options] = this.command(args);
            const child = spawn(file, argv, options);
            this.running.add(child);
            let stdout = "";
            let stderr = "";
            let settled = false;
            let killed = false;
            const finish = (result) => {
                if (settled)
                    return;
                settled = true;
                clearTimeout(timer);
                signal?.removeEventListener("abort", kill);
                this.running.delete(child);
                resolve(result);
            };
            const kill = () => {
                if (settled || killed)
                    return;
                killed = true;
                void this.stop(child).then(() => {
                    finish({ kind: "hung" });
                });
            };
            const timer = setTimeout(kill, Math.max(0, killAt - Date.now()));
            if (signal?.aborted)
                kill();
            else
                signal?.addEventListener("abort", kill, { once: true });
            child.stdout?.setEncoding("utf8").on("data", (d) => {
                stdout += d;
            });
            child.stderr?.setEncoding("utf8").on("data", (d) => {
                stderr += d;
            });
            child.on("error", (e) => {
                finish({ kind: "done", code: 127, stdout, stderr: e.message });
            });
            child.on("close", (code) => {
                // A killed call reports once its whole tree is gone, as hung.
                if (killed)
                    return;
                finish({ kind: "done", code: code ?? 1, stdout, stderr });
            });
        });
    }
    async stop(child) {
        const pid = child.pid;
        if (pid === undefined)
            return;
        if (this.platform === "win32") {
            await new Promise((resolve) => {
                let settled = false;
                const finish = () => {
                    if (settled)
                        return;
                    settled = true;
                    clearTimeout(timer);
                    resolve();
                };
                const timer = setTimeout(finish, TERM_GRACE_MS);
                try {
                    void this.terminate(pid).then(finish, finish);
                }
                catch {
                    finish();
                }
            });
            return;
        }
        try {
            process.kill(-pid, "SIGTERM");
        }
        catch {
            return;
        }
        for (let waited = 0; waited < TERM_GRACE_MS && alive(pid, true); waited += 50) {
            await pause(50);
        }
        try {
            process.kill(-pid, "SIGKILL");
        }
        catch {
            // the group is gone
        }
    }
    async stopAll() {
        this.halted = true;
        await Promise.all([...this.running].map((c) => this.stop(c)));
    }
}
/** The process-backed gh, or undefined when `gh` is not on PATH. */
export function createGh(env, platform, terminate = terminateWindows) {
    const bin = findGh(env, platform);
    return bin === undefined
        ? undefined
        : new GhProcesses(bin, platform, terminate);
}
