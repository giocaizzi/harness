import { spawnSync } from "node:child_process";
export function run(cmd, args, cwd, timeout) {
    const r = spawnSync(cmd, args, {
        cwd,
        encoding: "utf8",
        timeout,
        maxBuffer: 512 * 1024 * 1024,
        windowsHide: true,
        env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
    });
    if (r.error)
        return { code: -1, out: "", err: r.error.message };
    return { code: r.status ?? -1, out: r.stdout, err: r.stderr };
}
export function isRecord(v) {
    return typeof v === "object" && v !== null && !Array.isArray(v);
}
export function text(v) {
    return typeof v === "string" ? v : "";
}
export function epochOf(v) {
    const t = typeof v === "string" ? Date.parse(v) : Number.NaN;
    return Number.isNaN(t) ? undefined : Math.floor(t / 1000);
}
