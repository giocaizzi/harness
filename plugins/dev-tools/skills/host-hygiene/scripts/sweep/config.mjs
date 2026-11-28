import { BOT_BRANCH_GLOBS, DAY } from "../constants.mjs";
import { delimiter } from "node:path";
const USAGE = "usage: repo-sweep.mjs [--apply] [--auto] [--json] [--repo <dir>] [--remote-scope mine|all] | --stores [--json]";
// ---------------------------------------------------------------- config
function globToRegExp(glob) {
    const body = glob
        .split("*")
        .map((part) => part.replace(/[.+^${}()|[\]\\?]/g, "\\$&"))
        .join(".*");
    return new RegExp(`^${body}$`);
}
function days(value, fallback) {
    const n = Number(value);
    return value !== undefined && value !== "" && Number.isFinite(n) && n >= 0
        ? n
        : fallback;
}
/** Parse argv and env into a config; a string is a usage error. */
export function loadConfig(argv, env) {
    let apply = false;
    let auto = false;
    let json = false;
    let stores = false;
    let mutating = false;
    let repo = process.cwd();
    let scope = env.SWEEP_REMOTE_SCOPE ?? "mine";
    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i];
        if (arg === "--apply") {
            apply = true;
            mutating = true;
        }
        else if (arg === "--auto") {
            auto = true;
            mutating = true;
        }
        else if (arg === "--stores")
            stores = true;
        else if (arg === "--json")
            json = true;
        else if (arg === "--repo" || arg === "--remote-scope") {
            const value = argv[++i];
            if (value === undefined || value.startsWith("-"))
                return USAGE;
            if (arg === "--repo")
                repo = value;
            else {
                scope = value;
                mutating = true;
            }
        }
        else
            return USAGE;
    }
    if (scope !== "mine" && scope !== "all")
        return USAGE;
    if (stores && mutating)
        return USAGE;
    const remoteScope = scope;
    const now = Number(env.SWEEP_NOW);
    const keepGlobs = [
        ...BOT_BRANCH_GLOBS,
        ...(env.SWEEP_KEEP ?? "").split(/[\s,]+/).filter(Boolean),
    ];
    const roots = (env.SWEEP_WORKTREES_ROOT ?? "")
        .split(delimiter)
        .filter(Boolean);
    return {
        apply: apply || auto,
        auto,
        json,
        stores,
        repo,
        remoteScope,
        now: Number.isFinite(now) && env.SWEEP_NOW ? now : Date.now() / 1000,
        minAgeSeconds: days(env.SWEEP_MIN_AGE_H, 24) * 3600,
        idleSeconds: days(env.SWEEP_IDLE_DAYS, 7) * DAY,
        archiveSeconds: days(env.SWEEP_ARCHIVE_DAYS, 90) * DAY,
        keep: keepGlobs.map(globToRegExp),
        roots,
        gitleaks: env.SWEEP_GITLEAKS ?? "gitleaks",
        prsFile: env.SWEEP_GH_PRS,
        ghUser: env.SWEEP_GH_USER,
        visibility: env.SWEEP_GH_VISIBILITY,
        privateConfig: env.GITLEAKS_PRIVATE_CONFIG,
    };
}
