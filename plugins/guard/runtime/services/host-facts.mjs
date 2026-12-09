import { statfs } from "node:fs/promises";
import { platform, loadavg, cpus } from "node:os";
import { cpuPercentFrom } from "../../core/host.mjs";
import { resolve, dirname, join, delimiter } from "node:path";
import { existsSync, readdirSync, readFileSync, statSync, accessSync, constants, } from "node:fs";
import { execFile } from "node:child_process";
import { cdDirs } from "../../core/engine.mjs";
// Load average on Unix, cpu percent on Windows (sampled), free disk everywhere.
const PLAIN_DIR = /^[\w.@%+=:,\\/~-]+$/;
export async function hostFacts(cwd, signal) {
    try {
        const fs = await statfs(cwd ?? ".");
        const freeGb = Math.round((fs.bavail * fs.bsize) / 1073741824);
        if (platform() !== "win32") {
            const avg = loadavg()[0] ?? 0;
            return { load1: Math.round(avg * 100) / 100, freeGb };
        }
        const before = cpus();
        if (signal?.aborted)
            return { freeGb };
        await new Promise((resolve) => {
            const finish = () => {
                clearTimeout(timer);
                signal?.removeEventListener("abort", finish);
                resolve();
            };
            const timer = setTimeout(finish, 300);
            signal?.addEventListener("abort", finish, { once: true });
        });
        if (signal?.aborted)
            return { freeGb };
        return { cpuPercent: cpuPercentFrom(before, cpus()), freeGb };
    }
    catch {
        return {};
    }
}
// The Python manager of the project around cwd, from the nearest directory (up to the repo root) with a marker.
export function pythonManager(cwd) {
    try {
        for (let dir = resolve(cwd ?? ".");; dir = dirname(dir)) {
            const has = (f) => existsSync(join(dir, f));
            const requirements = () => existsSync(dir) &&
                readdirSync(dir).some((f) => /^requirements.*\.txt$/i.test(f));
            if (has("uv.lock"))
                return "uv";
            if (has("poetry.lock"))
                return "poetry";
            if (has("Pipfile.lock") || has("Pipfile"))
                return "pipenv";
            if (has("pyproject.toml")) {
                const toml = readFileSync(join(dir, "pyproject.toml"), "utf8");
                if (/^\[tool\.poetry\]/m.test(toml))
                    return "poetry";
                return !/^\[project\]/m.test(toml) && requirements() ? "pip" : "uv";
            }
            if (requirements())
                return "pip";
            if (has(".git") || dirname(dir) === dir)
                return null;
        }
    }
    catch {
        return null;
    }
}
// Blast-radius previews and worktree git checks: argv only (no shell), short timeout, null on failure.
export const run = (argv, cwd, ms = 5000, signal) => new Promise((res) => {
    const exe = argv[0];
    if (!exe) {
        res(null);
        return;
    }
    execFile(exe, argv.slice(1), { cwd, timeout: ms, ...(signal ? { signal } : {}) }, (err, stdout) => {
        res(err ? null : stdout);
    });
});
export function resolveGitleaks(env = process.env) {
    const win = platform() === "win32";
    const pathExtensions = (env.PATHEXT ?? "").split(";").filter(Boolean);
    const extensions = win
        ? pathExtensions.length
            ? pathExtensions
            : [".COM", ".EXE"]
        : [""];
    const dirs = (env.PATH ?? env.Path ?? "").split(delimiter).filter(Boolean);
    if (win) {
        const local = env.LOCALAPPDATA ??
            (env.USERPROFILE ? join(env.USERPROFILE, "AppData", "Local") : undefined);
        if (local)
            dirs.push(join(local, "Microsoft", "WinGet", "Links"));
        if (env.ProgramFiles)
            dirs.push(join(env.ProgramFiles, "WinGet", "Links"));
    }
    for (const dir of new Set(dirs)) {
        for (const extension of extensions) {
            const candidate = join(dir, `gitleaks${extension}`);
            try {
                if (statSync(candidate).isFile())
                    return candidate;
            }
            catch {
                // try the next PATH entry
            }
        }
    }
    return null;
}
export const runScan = (argv, cwd, ms = 20_000, signal) => new Promise((resolveResult) => {
    const executable = resolveGitleaks();
    if (!executable) {
        resolveResult({ status: "not-found" });
        return;
    }
    const started = Date.now();
    execFile(executable, argv.slice(1), { cwd, timeout: ms, ...(signal ? { signal } : {}) }, (error, stdout) => {
        if (!error) {
            resolveResult({ status: "ok", stdout });
            return;
        }
        if (signal?.aborted || error.killed || error.code === "ETIMEDOUT") {
            resolveResult({
                status: "timed-out",
                elapsedMs: Date.now() - started,
            });
            return;
        }
        if (error.code === "ENOENT" || error.code === "ENOTDIR") {
            resolveResult({ status: "not-found" });
            return;
        }
        resolveResult({
            status: "crashed",
            exitCode: typeof error.code === "number" ? error.code : null,
        });
    });
});
export function existingDirs(command, env, cwd) {
    const dirs = new Set();
    for (const d of cdDirs(command, env)) {
        if (!PLAIN_DIR.test(d))
            continue;
        try {
            if (statSync(resolve(cwd ?? ".", d)).isDirectory()) {
                dirs.add(d);
            }
        }
        catch {
            // missing: the cd may fail
        }
    }
    return dirs;
}
// Where the session is: the repo root (the nearest directory with a .git) and the cwd, `/` separators.
export function protectFacts(cwd) {
    const at = resolve(cwd ?? ".");
    let root = at;
    for (let dir = at;; dir = dirname(dir)) {
        if (existsSync(join(dir, ".git"))) {
            root = dir;
            break;
        }
        if (dirname(dir) === dir)
            break;
    }
    const slash = (p) => p.replace(/\\/g, "/");
    return { root: slash(root), cwd: slash(at) };
}
export const slashes = (p) => p.replace(/\\/g, "/");
export const isReadableFile = (path) => {
    try {
        accessSync(path, constants.R_OK);
        return statSync(path).isFile();
    }
    catch {
        return false;
    }
};
export const readText = (path) => {
    try {
        return readFileSync(path, "utf8");
    }
    catch {
        return null;
    }
};
