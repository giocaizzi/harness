// Saves the full log of a failed job where the agent can read it as data: <base>/logs/<run id>-<job id>.log,
// directories 0700 and files 0600. A base directory that is a symlink, or that someone else owns, is not trusted.
import { closeSync, constants, lstatSync, mkdirSync, openSync, writeSync, } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { nonEmpty } from "../core/args.mjs";
/** `HARNESS_CI_WATCH_DIR`, else `${XDG_STATE_HOME:-~/.local/state}/harness/ci-watch` (Windows: `%LOCALAPPDATA%\harness\ci-watch`). */
export function baseDir(env, platform) {
    const set = env.HARNESS_CI_WATCH_DIR;
    if (set)
        return set;
    if (platform === "win32") {
        return join(nonEmpty(env.LOCALAPPDATA) ?? join(homedir(), "AppData", "Local"), "harness", "ci-watch");
    }
    const state = nonEmpty(env.XDG_STATE_HOME) ?? join(homedir(), ".local", "state");
    return join(state, "harness", "ci-watch");
}
/** Why a directory cannot be trusted, or undefined (POSIX only: Windows has no uid or mode to check). */
function untrusted(dir, platform) {
    const st = lstatSync(dir);
    if (st.isSymbolicLink())
        return `${dir} is a symlink`;
    if (!st.isDirectory())
        return `${dir} is not a directory`;
    if (platform !== "win32" && st.uid !== process.getuid?.()) {
        return `${dir} is owned by another user`;
    }
    return undefined;
}
export function createLogs(env, platform) {
    const base = baseDir(env, platform);
    return {
        save(runId, jobId, text) {
            try {
                const logs = join(base, "logs");
                for (const dir of [base, logs]) {
                    mkdirSync(dir, { recursive: true, mode: 0o700 });
                    const why = untrusted(dir, platform);
                    if (why)
                        return Promise.resolve({ why });
                }
                const path = join(logs, `${String(runId)}-${String(jobId)}.log`);
                const flags = constants.O_WRONLY |
                    constants.O_CREAT |
                    constants.O_TRUNC |
                    (constants.O_NOFOLLOW ?? 0);
                const fd = openSync(path, flags, 0o600);
                try {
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
