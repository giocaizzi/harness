import {} from "../types.mjs";
import { branchFacts, isRisky, pushScanFacts, regenFacts, refFacts, remoteDeleteFacts, stackEarlyFacts, stackEarlyTargets, stackFacts, stackTargets, tagFacts, tagTargets, worktreeFacts, } from "../../core/engine.mjs";
import { runIdentified } from "../services/run-context.mjs";
import { startSessionSweep, sweepNotice, takeAgentNotes, } from "../services/lifecycle.mjs";
import { effectiveRules } from "../../core/toggles.mjs";
import { resolve } from "node:path";
export async function pushScanLookup(command, rules, env, run, scan, ms, signal) {
    return within((lookupSignal) => pushScanFacts(command, rules, runWithSignal(run, lookupSignal), env, lookupSignal, scan), ms, { "": { findings: [], private: [], status: "unavailable" } }, signal);
}
export function commandRunners(deps, cwd, defaultRun, signal) {
    const inCwd = (argv, dir, ms, runSignal = signal) => (deps.run ?? defaultRun)(argv, dir == null ? cwd : resolve(cwd ?? ".", dir), ms, runSignal);
    const runWith = (runSignal) => (argv, dir, ms) => inCwd(argv, dir, ms, runSignal);
    const scanRunner = deps.scanRun;
    const scan = scanRunner === undefined
        ? undefined
        : (argv, dir, ms, runSignal) => scanRunner(argv, dir == null ? cwd : resolve(cwd ?? ".", dir), ms, runSignal);
    return { inCwd, runWith, ...(scan === undefined ? {} : { scan }) };
}
export function riskyFacts(command, env, rules, run, ms, signal) {
    return within((lookupSignal) => Promise.all([
        worktreeFacts(command, env, rules, runWithSignal(run, lookupSignal)),
        branchFacts(command, rules, runWithSignal(run, lookupSignal), env),
        regenFacts(command, env, rules, runWithSignal(run, lookupSignal)),
        refFacts(command, rules, runWithSignal(run, lookupSignal), env),
        remoteDeleteFacts(command, rules, runWithSignal(run, lookupSignal), env),
    ]), ms, null, signal);
}
const runWithSignal = (run, signal) => (argv, cwd, ms) => run(argv, cwd, ms, signal);
const runUntil = (run, signal, deadlineAt) => (argv, cwd) => {
    const remaining = deadlineAt - Date.now();
    return remaining <= 0
        ? Promise.resolve(null)
        : run(argv, cwd, remaining, signal);
};
export async function hostFactsWithin(load, cwd, ms, signal, heavyScript) {
    const result = await within((lookupSignal) => Promise.resolve()
        .then(() => load(cwd, lookupSignal))
        .then((facts) => ({ facts, ok: true }), (error) => ({ error, ok: false })), ms, { facts: {}, ok: true }, signal);
    if (!result.ok)
        throw result.error;
    return {
        ...result.facts,
        ...(heavyScript ? { heavyScript } : {}),
    };
}
export async function stackLookups(command, rules, env, reminded, run, maxMs, signal) {
    const targets = stackTargets(command, rules, env);
    const earlyTargets = stackEarlyTargets(command, env);
    if (!targets.some((target) => target.verb === "create" || !reminded.includes("stack")) &&
        !earlyTargets.length)
        return undefined;
    const budget = Math.max(0, maxMs);
    const deadlineAt = Date.now() + budget;
    const stack = await within((lookupSignal) => stackFacts(command, rules, runUntil(run, lookupSignal, deadlineAt), env), budget, {}, signal);
    const early = earlyTargets.length > 0
        ? await within((lookupSignal) => stackEarlyFacts(command, runUntil(run, lookupSignal, deadlineAt), env, (key) => reminded.includes(key)), Math.max(0, deadlineAt - Date.now()), null, signal)
        : undefined;
    return { stack, ...(early === undefined ? {} : { early }) };
}
export async function tagLookup(command, rules, env, run, ms, signal) {
    if (!tagTargets(command, rules, env).some((target) => !target.name.startsWith("<")))
        return undefined;
    return ((await within((lookupSignal) => tagFacts(command, rules, runWithSignal(run, lookupSignal), env), ms, null, signal)) ?? {});
}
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
export const within = (work, ms, fallback, parentSignal) => new Promise((res) => {
    const controller = new AbortController();
    const signal = parentSignal
        ? AbortSignal.any([parentSignal, controller.signal])
        : controller.signal;
    let settled = false;
    const finish = (value) => {
        if (settled)
            return;
        settled = true;
        clearTimeout(timer);
        parentSignal?.removeEventListener("abort", onParentAbort);
        res(value);
    };
    const onParentAbort = () => {
        controller.abort();
        finish(fallback);
    };
    const timer = setTimeout(() => {
        controller.abort();
        finish(fallback);
    }, Math.max(0, ms));
    if (parentSignal?.aborted) {
        onParentAbort();
        return;
    }
    parentSignal?.addEventListener("abort", onParentAbort, { once: true });
    if (ms <= 0) {
        controller.abort();
        finish(fallback);
        return;
    }
    Promise.resolve()
        .then(() => work(signal))
        .then((value) => {
        finish(value);
    }, () => {
        controller.abort();
        finish(fallback);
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
export const SCAN_MS = 20_000;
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
