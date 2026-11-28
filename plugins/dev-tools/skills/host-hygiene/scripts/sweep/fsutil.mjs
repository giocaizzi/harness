import { WALK_CAP } from "../constants.mjs";
import { lstatSync, readdirSync, chmodSync, renameSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
// ---------------------------------------------------------------- filesystem helpers
/** Depth-first walk without following links; `visit` returns true to stop. Returns whether it stopped. */
function walk(root, visit, skip = []) {
    let seen = 0;
    const step = (path) => {
        if (++seen > WALK_CAP)
            return true;
        let st;
        try {
            st = lstatSync(path);
        }
        catch {
            return false;
        }
        if (visit(path, st))
            return true;
        if (!st.isDirectory())
            return false;
        let names;
        try {
            names = readdirSync(path);
        }
        catch {
            return false;
        }
        return names.some((name) => !skip.includes(name) && step(join(path, name)));
    };
    return step(root);
}
export function makeWritable(root) {
    walk(root, (path, st) => {
        if (!st.isSymbolicLink()) {
            try {
                chmodSync(path, st.mode | 0o200);
            }
            catch {
                // git worktree remove reports what is left
            }
        }
        return false;
    });
}
export function modifiedSince(root, since) {
    return walk(root, (path, st) => path !== root && st.mtimeMs / 1000 > since, [
        ".git",
        "node_modules",
    ]);
}
export function treeSize(root) {
    let bytes = 0;
    walk(root, (_path, st) => {
        if (st.isFile())
            bytes += st.size;
        return false;
    });
    return `${(bytes / 1048576).toFixed(1)} MB`;
}
/** True when a process may hold files under dir; any error counts as in use. */
export function inUse(dir) {
    if (process.platform === "win32") {
        const probe = `${dir}.sweep-probe`;
        try {
            renameSync(dir, probe);
        }
        catch {
            return true;
        }
        try {
            renameSync(probe, dir);
        }
        catch {
            return true;
        }
        return false;
    }
    const r = spawnSync("lsof", ["+D", dir], {
        encoding: "utf8",
        timeout: 120000,
        maxBuffer: 64 * 1024 * 1024,
    });
    if (r.error || r.status === null || r.status > 1)
        return true;
    return r.stdout.split("\n").filter((l) => l.trim() !== "").length > 1;
}
