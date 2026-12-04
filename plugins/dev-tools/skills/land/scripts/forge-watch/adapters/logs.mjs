// Saves the full log of a failed job where the agent can read it as data: <base>/logs/<run id>-<job id>.log,
// directories 0700 and files 0600 (an existing one is tightened). A base directory that is a symlink, or that
// someone else owns, is not trusted; one named by HARNESS_FORGE_WATCH_DIR is never chmod-ed, and refused when group- or
// other-writable. Logs older than 7 days are deleted before a save.
import { chmodSync, closeSync, constants, fchmodSync, lstatSync, mkdirSync, openSync, readdirSync, unlinkSync, writeSync, } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { nonEmpty } from "../core/args.mjs";
/** `HARNESS_FORGE_WATCH_DIR`, else `${XDG_STATE_HOME:-~/.local/state}/harness/forge-watch` (Windows: `%LOCALAPPDATA%\harness\forge-watch`). */
export function baseDir(env, platform) {
    const set = env.HARNESS_FORGE_WATCH_DIR;
    if (set)
        return set;
    if (platform === "win32") {
        return join(nonEmpty(env.LOCALAPPDATA) ?? join(homedir(), "AppData", "Local"), "harness", "forge-watch");
    }
    const state = nonEmpty(env.XDG_STATE_HOME) ?? join(homedir(), ".local", "state");
    return join(state, "harness", "forge-watch");
}
/** Why a directory cannot be trusted, or undefined (POSIX only: Windows has no uid or mode to check). */
function untrusted(dir, platform, mine) {
    const st = lstatSync(dir);
    if (st.isSymbolicLink())
        return `${dir} is a symlink`;
    if (!st.isDirectory())
        return `${dir} is not a directory`;
    if (platform !== "win32") {
        if (st.uid !== process.getuid?.())
            return `${dir} is owned by another user`;
        // The engine's own directories are tightened; a base the user named is never chmod-ed, only refused when writable by others.
        if (mine) {
            if ((st.mode & 0o077) !== 0)
                chmodSync(dir, 0o700);
        }
        else if ((st.mode & 0o022) !== 0) {
            return `${dir} is writable by group or others`;
        }
    }
    return undefined;
}
const MAX_AGE_MS = 7 * 24 * 3600 * 1000;
/** Deletes this dir's `*.log` files older than 7 days: regular files the user owns, never through a symlink. */
function prune(dir, platform, now) {
    for (const entry of readdirSync(dir)) {
        if (!entry.endsWith(".log"))
            continue;
        try {
            const file = join(dir, entry);
            const st = lstatSync(file);
            const mine = platform === "win32" || st.uid === process.getuid?.();
            if (st.isFile() && mine && now - st.mtimeMs > MAX_AGE_MS) {
                unlinkSync(file);
            }
        }
        catch {
            // gone or not ours to remove
        }
    }
}
export function createLogs(env, platform) {
    const base = baseDir(env, platform);
    const named = Boolean(env.HARNESS_FORGE_WATCH_DIR);
    return {
        save(runId, jobId, text) {
            try {
                const logs = join(base, "logs");
                for (const dir of [base, logs]) {
                    mkdirSync(dir, { recursive: true, mode: 0o700 });
                    const why = untrusted(dir, platform, dir === logs || !named);
                    if (why)
                        return Promise.resolve({ why });
                }
                prune(logs, platform, Date.now());
                const path = join(logs, `${String(runId)}-${String(jobId)}.log`);
                const flags = constants.O_WRONLY |
                    constants.O_CREAT |
                    constants.O_TRUNC |
                    (constants.O_NOFOLLOW ?? 0);
                const fd = openSync(path, flags, 0o600);
                try {
                    if (platform !== "win32")
                        fchmodSync(fd, 0o600);
                    writeSync(fd, text);
                }
                finally {
                    closeSync(fd);
                }
                return Promise.resolve({ path });
            }
            catch (e) {
                return Promise.resolve({
                    why: e instanceof Error ? e.message : "write failed",
                });
            }
        },
    };
}
