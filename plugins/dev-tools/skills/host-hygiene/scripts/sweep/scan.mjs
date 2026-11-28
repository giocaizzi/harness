import {} from "./context.mjs";
import { isRecord, run, text } from "./process.mjs";
import { accessSync, constants as fsConstants } from "node:fs";
// ---------------------------------------------------------------- secret scan
function scanOnce(ctx, oid, config) {
    const args = [
        "git",
        "--no-banner",
        "--redact",
        "--log-opts",
        `--diff-merges=remerge ${oid} --not --remotes=origin`,
        ...(config === undefined ? [] : ["--config", config]),
    ];
    const bin = ctx.cfg.gitleaks;
    const script = /\.[cm]?js$/.test(bin);
    const r = script
        ? run(process.execPath, [bin, ...args], ctx.dir, 120000)
        : run(bin, args, ctx.dir, 120000);
    if (r.code === 0)
        return undefined;
    const pass = config === undefined ? "secret scan" : "private-name scan";
    if (r.code === -1)
        return `${pass} unavailable: ${r.err.split("\n")[0] ?? ""}`;
    return r.code === 1
        ? `${pass} reported a finding`
        : `${pass} failed (exit ${String(r.code)})`;
}
function visibility(ctx) {
    if (ctx.cfg.visibility !== undefined)
        return ctx.cfg.visibility.toLowerCase();
    const r = run("gh", ["repo", "view", "--json", "visibility"], ctx.dir, 30000);
    if (r.code !== 0)
        return "unknown";
    try {
        const data = JSON.parse(r.out);
        return isRecord(data) ? text(data.visibility).toLowerCase() : "unknown";
    }
    catch {
        return "unknown";
    }
}
/** Why an archive push must not happen, or undefined when the commits origin lacks are clean. */
export function scanFailure(ctx, oid) {
    const first = scanOnce(ctx, oid);
    if (first !== undefined)
        return first;
    const config = ctx.cfg.privateConfig;
    const public_ = !["private", "internal"].includes(visibility(ctx));
    if (!public_ || config === undefined)
        return undefined;
    try {
        accessSync(config, fsConstants.R_OK);
    }
    catch {
        return undefined;
    }
    return scanOnce(ctx, oid, config);
}
