import { performance } from "node:perf_hooks";
import { DEFAULT_TIMEOUT_MS, defaultSyncRunner, fingerprint, getErrorCode, runDetached, } from "./runner.mjs";
import { gateFailClosed } from "./result-gate.mjs";
import {} from "./stop-check.mjs";
import { changes, hostStrain, lastGreen, lock, markGreen, } from "./green-state.mjs";
import {} from "../../types.mjs";
import { docsOnly } from "../../../core/docsonly.mjs";
import { failedTarget, scrub } from "../../services/telemetry.mjs";
import { ruleOn } from "../../../core/toggles.mjs";
const blockOf = (reason) => ({
    decision: "block",
    reason,
    hookSpecificOutput: { hookEventName: "Stop", decision: "block", reason },
});
const stopTimeout = (env) => {
    const override = Number(env.GUARD_STOP_TIMEOUT_MS);
    return Number.isFinite(override) && override !== 0
        ? override
        : DEFAULT_TIMEOUT_MS;
};
// The answer to a crash: nothing for a gate that passed, the gate's own block for one that blocked, and the fail-closed
// gate answer when the gate had not finished.
export function crashAnswer(gate, env, input, why = "internal error") {
    if (gate.done)
        return gate.reason ? blockOf(gate.reason) : null;
    const reason = gateFailClosed(env, input, why);
    return reason ? blockOf(reason) : null;
}
export class StdinReadError extends Error {
}
export function resolveMakeTarget(cwd, run = defaultSyncRunner, timeout = DEFAULT_TIMEOUT_MS, now = () => performance.now()) {
    return resolveMakeTargetResult(cwd, run, timeout, now).target;
}
function resolveMakeTargetResult(cwd, run, timeout, now) {
    const budget = Number.isFinite(timeout)
        ? Math.max(0, timeout)
        : DEFAULT_TIMEOUT_MS;
    const deadline = now() + budget;
    for (const target of ["check-fast", "check"]) {
        const remaining = Math.floor(deadline - now());
        if (remaining <= 0)
            return { target: null, timedOutTarget: target };
        const result = run("make", ["-n", target], {
            cwd,
            encoding: "utf8",
            timeout: remaining,
            windowsHide: true,
        });
        if (result.status === 0) {
            return { target, timedOutTarget: null };
        }
        if (getErrorCode(result.error) === "ETIMEDOUT" || deadline - now() <= 0) {
            return { target: null, timedOutTarget: target };
        }
    }
    return { target: null, timedOutTarget: null };
}
export function verifyChangeEligibility(cwd, run = defaultSyncRunner, env = process.env, timeout = DEFAULT_TIMEOUT_MS, now = () => performance.now()) {
    const budget = Number.isFinite(timeout)
        ? Math.max(0, timeout)
        : DEFAULT_TIMEOUT_MS;
    const deadline = now() + budget;
    const remaining = () => Math.max(0, deadline - now());
    const fp = fingerprint(cwd, run, Math.min(3_000, remaining()), now);
    if (fp === null)
        return { eligible: true, fingerprint: null };
    const green = lastGreen(cwd);
    if (fp === green.fp)
        return { eligible: false, fingerprint: fp };
    const changed = changes(cwd, green.head, run, remaining(), now);
    if (changed?.paths.length === 0 && env.GUARD_STOP_CHECK !== "force") {
        return { eligible: false, fingerprint: fp };
    }
    if (changed &&
        changed.paths.length > 0 &&
        docsOnly(changed.paths, changed.rules)) {
        return { eligible: false, fingerprint: fp };
    }
    return { eligible: true, fingerprint: fp };
}
export async function executeMakeCheck(target, cwd, fp, run = defaultSyncRunner, { exec = run === defaultSyncRunner
    ? runDetached
    : (c, a, o) => {
        const res = run(c, a, o);
        const errCode = getErrorCode(res.error);
        return Promise.resolve({
            stdout: res.stdout,
            stderr: res.stderr,
            status: res.status,
            error: res.error,
            timedOut: errCode === "ETIMEDOUT",
        });
    }, strain = hostStrain, report = () => {
    // default report ignore
}, } = {}, env = process.env, deadline, now = () => performance.now()) {
    const configuredTimeout = stopTimeout(env);
    const clock = now;
    const cutoff = deadline ?? clock() + configuredTimeout;
    const remaining = () => Math.max(0, cutoff - clock());
    const deferred = (why, attrs = {}) => {
        report({ result: "deferred", target, why, ...attrs });
        return {
            systemMessage: `make ${target} deferred (${why}); it runs at the next stop. Run it before you ship.`,
        };
    };
    const strained = env.GUARD_STOP_CHECK === "force" ? null : strain(cwd);
    if (strained)
        return deferred(`host strained: ${strained}`);
    const unlock = lock(cwd);
    if (!unlock)
        return deferred("another stop check is running in this repo");
    const started = clock();
    let r;
    try {
        const timeout = Math.floor(remaining());
        if (timeout <= 0) {
            return deferred(`did not finish within ${String(Math.round(configuredTimeout / 1000))} s`);
        }
        r = await exec("make", [target], {
            cwd,
            encoding: "utf8",
            timeout,
            windowsHide: true,
        });
    }
    finally {
        unlock();
    }
    const done = (result) => {
        report({ result, target, duration_ms: clock() - started });
    };
    if (r.timedOut || getErrorCode(r.error) === "ETIMEDOUT" || remaining() <= 0) {
        return deferred(`did not finish within ${String(Math.round(configuredTimeout / 1000))} s`, { duration_ms: clock() - started });
    }
    if (r.status === 0) {
        const timeout = remaining();
        if (fp && timeout > 0)
            markGreen(cwd, fp, run, timeout, clock);
        done("pass");
        return null;
    }
    const all = `${r.stdout}${r.stderr}`.trimEnd();
    const allLines = all.split("\n");
    const lastLine = allLines[allLines.length - 1];
    report({
        result: "fail",
        target,
        duration_ms: clock() - started,
        failed_target: failedTarget(all),
        last_line: scrub(lastLine),
    });
    const out = allLines.slice(-40).join("\n");
    const fallbackError = r.error?.message ?? `exit ${String(r.status ?? "unknown")}`;
    const reason = `make ${target} failed; fix before finishing:\n${out ? out : fallbackError}`;
    return {
        decision: "block",
        reason,
        hookSpecificOutput: { hookEventName: "Stop", decision: "block", reason },
    };
}
export async function makeCheck(input, run = defaultSyncRunner, opts = {}) {
    if (input.stop_hook_active || !ruleOn(process.env, "stop-check")) {
        return null;
    }
    const cwd = input.cwd ?? process.cwd();
    const configuredTimeout = stopTimeout(process.env);
    const now = opts.now ?? (() => performance.now());
    const deadline = now() + configuredTimeout;
    const remaining = () => Math.max(0, deadline - now());
    const resolution = resolveMakeTargetResult(cwd, run, remaining(), now);
    const target = resolution.target ?? resolution.timedOutTarget;
    if (!target)
        return null;
    if (resolution.timedOutTarget) {
        return executeMakeCheck(target, cwd, null, run, opts, process.env, now(), now);
    }
    const { eligible, fingerprint: fp } = verifyChangeEligibility(cwd, run, process.env, remaining(), now);
    if (!eligible)
        return null;
    return executeMakeCheck(target, cwd, fp, run, opts, process.env, deadline, now);
}
