import { createHash } from "node:crypto";
import { isRecord } from "../../types.mjs";
import { spawnSync, spawn } from "node:child_process";
import { platform } from "node:os";
export const DEFAULT_TIMEOUT_MS = 300_000;
const MAX_UNTRACKED = 2000;
const FINGERPRINT_GIT_TIMEOUT_MS = 3_000;
const TASKKILL_TIMEOUT_MS = 3_000;
export const sha = (s) => createHash("sha256").update(s).digest("hex");
export function getErrorCode(err) {
    if (isRecord(err) && typeof err.code === "string") {
        return err.code;
    }
    return undefined;
}
export const defaultSyncRunner = (cmd, args, opts) => {
    const userOpts = isRecord(opts) ? opts : {};
    return spawnSync(cmd, args, {
        ...userOpts,
        encoding: "utf8",
    });
};
// What "unchanged" means: same HEAD, same diff against it, same untracked files, names and contents. Null outside
// a git repo, when git fails or past MAX_UNTRACKED untracked files, which means "always run".
export function fingerprint(cwd, run = defaultSyncRunner) {
    const git = (args, input) => run("git", args, {
        cwd,
        encoding: "utf8",
        windowsHide: true,
        input,
        timeout: FINGERPRINT_GIT_TIMEOUT_MS,
    });
    const parts = [
        git(["rev-parse", "HEAD"]),
        git(["diff", "HEAD"]),
        git(["ls-files", "-o", "--exclude-standard", "-z"]),
    ];
    if (parts.some((p) => p.status !== 0))
        return null;
    const untrackedPart = parts[2];
    const untracked = (untrackedPart?.stdout ?? "").split("\0").filter(Boolean);
    if (untracked.length > MAX_UNTRACKED)
        return null;
    if (untracked.length) {
        const hashes = git(["hash-object", "--stdin-paths"], untracked.join("\n"));
        if (hashes.status !== 0)
            return null;
        parts.push(hashes);
    }
    return sha(parts.map((p) => p.stdout).join("\0"));
}
// Runs make with no terminal: stdin closed, output piped, in its own session (`detached`: setsid on Unix, its own
// process group), with CI=1 and TERM=dumb. Past `timeout` the whole group is killed, grandchildren included.
export function runDetached(cmd, args, { cwd, timeout, hostPlatform = platform(), syncRunner = defaultSyncRunner, }) {
    return new Promise((res) => {
        let stdout = "";
        let stderr = "";
        let timedOut = false;
        let settled = false;
        const child = spawn(cmd, args, {
            cwd,
            detached: true,
            stdio: ["ignore", "pipe", "pipe"],
            windowsHide: true,
            env: { ...process.env, CI: "1", TERM: "dumb" },
        });
        const finish = (r) => {
            if (settled)
                return;
            settled = true;
            clearTimeout(timer);
            res({ stdout, stderr, timedOut, ...r });
        };
        child.stdout.on("data", (d) => {
            stdout += d.toString();
        });
        child.stderr.on("data", (d) => {
            stderr += d.toString();
        });
        const timer = setTimeout(() => {
            timedOut = true;
            const killDirectChild = () => {
                try {
                    child.kill("SIGKILL");
                }
                catch {
                    // A failed fallback must not prevent this stop check from settling.
                }
            };
            if (hostPlatform === "win32") {
                let treeKilled = false;
                if (child.pid) {
                    try {
                        const result = syncRunner("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true, timeout: TASKKILL_TIMEOUT_MS });
                        treeKilled = result.status === 0 && result.error === undefined;
                    }
                    catch {
                        // Fall back to the direct child if taskkill cannot be started.
                    }
                }
                if (!treeKilled)
                    killDirectChild();
            }
            else if (child.pid) {
                try {
                    process.kill(-child.pid, "SIGKILL");
                }
                catch {
                    killDirectChild();
                }
            }
            else {
                killDirectChild();
            }
            child.stdout.destroy();
            child.stderr.destroy();
            child.unref();
            finish({ status: null });
        }, timeout);
        child.on("error", (error) => {
            finish({ status: null, error });
        });
        child.on("close", (status) => {
            finish({ status });
        });
    });
}
