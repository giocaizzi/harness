import {} from "../types.mjs";
import { isRisky } from "../../core/engine.mjs";
import { runIdentified } from "../services/run-context.mjs";
import { startSessionSweep, sweepNotice, takeAgentNotes, } from "../services/lifecycle.mjs";
import { effectiveRules } from "../../core/toggles.mjs";
export const hostAttrs = (host) => ({
    load1: host.load1,
    cpu_percent: host.cpuPercent,
    free_gb: host.freeGb,
});
export const preToolUse = (decision, reason, harness) => {
    if (harness === "antigravity") {
        return {
            stdout: JSON.stringify({ decision, ...(reason ? { reason } : {}) }),
        };
    }
    return {
        stdout: JSON.stringify({
            hookSpecificOutput: {
                hookEventName: "PreToolUse",
                permissionDecision: decision,
                permissionDecisionReason: reason,
            },
        }),
    };
};
// Risky for the crash fallback: also a lease push, which is risky only through facts the crashed engine did not judge.
export const crashRisky = (command, rules) => isRisky(command, rules) || command.includes("--force-w");
// The answer when guard itself crashed: a PreToolUse in a run is denied (a crash must not let a tool call through), in
// every mode; the manifest variable counts as set when defined, even blank, as the loader reads it. Anything else is
// allowed.
export function crashResult(input, env, harness) {
    return input.hook_event_name === "PreToolUse" && runIdentified(env)
        ? preToolUse("deny", "The command guard failed in a registered run, so this tool call was not run.", harness)
        : {};
}
export const note = (context, notice) => ({
    stdout: JSON.stringify({
        hookSpecificOutput: {
            hookEventName: "PreToolUse",
            additionalContext: context,
        },
        ...(notice ? { systemMessage: notice } : {}),
    }),
});
export const fire = (deps, event, attrs, cwd) => {
    try {
        Promise.resolve(deps.emit?.(event, attrs, cwd)).catch(() => {
            /* ignore */
        });
    }
    catch {
        // a failed record changes nothing
    }
};
export const within = (promise, ms, fallback) => new Promise((res) => {
    const timer = setTimeout(() => {
        res(fallback);
    }, ms);
    promise.then((v) => {
        clearTimeout(timer);
        res(v);
    }, () => {
        clearTimeout(timer);
        res(fallback);
    });
});
export const lifecycleOf = (deps) => ({
    startSessionSweep,
    sweepNotice,
    takeAgentNotes,
    ...deps.lifecycle,
});
// One deadline per command for every fact it gathers, kept under the 30 s PreToolUse timeout in hooks.json: the push
// scan runs first with up to SCAN_MS, and the other lookups get what is left.
export const TOTAL_MS = 24_000;
export const SCAN_MS = 15_000;
// An off switch the hook's env sets, else the process's (a test run exports GUARD_PUSH_SCAN and GUARD_LIFECYCLE off).
const flag = (deps, name) => deps.env?.[name] ?? process.env[name] ?? "";
// Which rules run for this call: GUARD_RULES and each rule's older switch from the hook's environment (the process's
// for the switches a test run exports), with the capabilities a registered run requires kept on (core/toggles).
export const togglesOf = (deps, ctx) => effectiveRules({
    ...deps.env,
    GUARD_PUSH_SCAN: flag(deps, "GUARD_PUSH_SCAN"),
    GUARD_LIFECYCLE: flag(deps, "GUARD_LIFECYCLE"),
}, ctx.state === "registered" ? ctx.registration.requires : []);
export const ALLOW_SAMPLE = 10;
export const PREVIEW_MS = 3_000;
export const STACK_MS = 5_000;
export const ON = /^(1|true|on)$/i;
