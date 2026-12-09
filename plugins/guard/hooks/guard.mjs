// Command hook for Claude Code, Copilot CLI, Antigravity, and VS Code Copilot: one hooks.json, one script, every OS.
// Both harnesses send Claude's payload (snake_case, `hook_event_name`); Copilot maps the PascalCase events
// and reads `hookSpecificOutput.permissionDecision`. A hook is a fresh process, so per-session facts
// (loaded skills, rules already reminded) live in a JSON file under $CLAUDE_PLUGIN_DATA.
import {} from "../adapters/antigravity.mjs";
import { appendDecision } from "../runtime/services/telemetry.mjs";
import { preToolUse } from "../runtime/handlers/respond.mjs";
import { handle } from "../runtime/handlers/handle.mjs";
import { crashResult, } from "../runtime/handlers/respond.mjs";
import { hostFacts, pythonManager, run, runScan, } from "../runtime/services/host-facts.mjs";
import { codexAsks } from "../adapters/codex.mjs";
import { contractProbe } from "../runtime/services/contract.mjs";
import { describeInstalled } from "../runtime/services/describe.mjs";
import { readStdin, PRE_TOOL_DEADLINE_MS, PRE_TOOL_STDIN_MS, EVENT_DEADLINE_MS, } from "../runtime/services/stdin.mjs";
import { pluginDataDir } from "../runtime/services/data.mjs";
import { harnessName, recordAttrs } from "../runtime/services/telemetry.mjs";
import { emit } from "../runtime/services/otel.mjs";
import { isRecord } from "../runtime/types.mjs";
import { pathToFileURL } from "node:url";
// A PreToolUse payload that cannot be read whole is denied, never allowed: the guard did not see the tool call.
export function denyUnreadable(why, isAgy) {
    const reason = `guard: could not read this tool call (${why}), so it is denied. Retry it once; a tool input over 32 MiB is always denied, so split it. If it is denied again, stop and tell the user that guard cannot read tool calls.`;
    try {
        appendDecision(process.env, { decision: "deny", rule: "guard-input" });
    }
    catch {
        // telemetry only
    }
    process.stdout.write(preToolUse("deny", reason, isAgy ? "antigravity" : undefined).stdout ?? "", () => {
        process.exit(0);
    });
}
async function main() {
    if (process.argv.includes("--contract")) {
        process.stdout.write(`${JSON.stringify(contractProbe())}\n`);
        return;
    }
    if (process.argv.includes("--describe")) {
        process.stdout.write(`${JSON.stringify(describeInstalled())}\n`);
        return;
    }
    const flagHarness = process.argv
        .find((a) => a.startsWith("--harness="))
        ?.slice(10);
    const isAgy = flagHarness === "antigravity";
    const isPre = process.argv[2] === "PreToolUse" || isAgy;
    const deadlineAt = isPre ? Date.now() + PRE_TOOL_DEADLINE_MS : undefined;
    const deadlineController = isPre ? new AbortController() : undefined;
    if (deadlineController) {
        const timer = setTimeout(() => {
            deadlineController.abort();
        }, PRE_TOOL_DEADLINE_MS);
        timer.unref();
    }
    const read = await readStdin(process.stdin, {
        deadlineMs: isPre ? PRE_TOOL_STDIN_MS : EVENT_DEADLINE_MS,
        ...(deadlineAt === undefined ? {} : { deadlineAt }),
    });
    const failClosed = (why) => {
        if (isPre) {
            denyUnreadable(why, isAgy);
        }
    };
    if (!read.ok) {
        failClosed(read.why);
        return;
    }
    const raw = read.text;
    if (!raw.trim()) {
        // a TTY (manual run) reads as empty too: only a closed pipe with nothing on it is an unreadable call
        if (!process.stdin.isTTY)
            failClosed("empty input");
        return;
    }
    let parsed;
    try {
        parsed = JSON.parse(raw);
    }
    catch {
        failClosed("input is not JSON");
        return;
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        failClosed("input is not a JSON object");
        return;
    }
    const input = parsed;
    if (!input.hook_event_name && process.argv[2]) {
        input.hook_event_name = process.argv[2];
    }
    if (input.toolCall && !input.hook_event_name) {
        input.hook_event_name = "PreToolUse";
    }
    const dataDir = pluginDataDir();
    const noAsk = process.argv.includes("--no-ask");
    const harness = flagHarness ??
        (input.toolCall
            ? "antigravity"
            : noAsk
                ? "codex"
                : harnessName(process.argv, process.env));
    const out = await handle(input, {
        dataDir,
        harness,
        env: process.env,
        hostFacts,
        run,
        scanRun: runScan,
        ...(deadlineAt === undefined ? {} : { deadlineAt }),
        ...(deadlineController === undefined
            ? {}
            : { signal: deadlineController.signal }),
        pythonManager,
        noAsk,
        readTool: !noAsk,
        nativeAsk: noAsk
            ? (command, rule) => codexAsks(process.env, input.transcript_path)?.(command, rule) ??
                false
            : undefined,
        emit: (event, attrs, cwd) => new Promise((r) => setImmediate(r)).then(() => emit(process.env, event, recordAttrs(attrs, cwd, harness))),
    }).catch(() => crashResult(input, process.env, harness));
    if (harness === "antigravity") {
        let agOut = { decision: "allow" };
        if (out.stdout) {
            try {
                const parsed = JSON.parse(out.stdout);
                if (isRecord(parsed)) {
                    const hso = isRecord(parsed.hookSpecificOutput)
                        ? parsed.hookSpecificOutput
                        : undefined;
                    const decision = (typeof parsed.decision === "string"
                        ? parsed.decision
                        : undefined) ??
                        (typeof hso?.permissionDecision === "string"
                            ? hso.permissionDecision
                            : undefined);
                    const reason = (typeof parsed.reason === "string" ? parsed.reason : undefined) ??
                        (typeof hso?.permissionDecisionReason === "string"
                            ? hso.permissionDecisionReason
                            : undefined);
                    if (decision === "deny" || decision === "ask") {
                        agOut = { decision, ...(reason ? { reason } : {}) };
                    }
                    else if (decision === "allow") {
                        agOut = { decision: "allow", ...(reason ? { reason } : {}) };
                    }
                }
            }
            catch {
                agOut = { decision: "allow" };
            }
        }
        process.stdout.write(JSON.stringify(agOut));
        if (out.stderr)
            process.stderr.write(out.stderr);
        process.exit(0);
    }
    if (out.stdout)
        process.stdout.write(out.stdout);
    if (out.stderr)
        process.stderr.write(out.stderr);
}
const entryArg = process.argv[1];
if (entryArg && import.meta.url === pathToFileURL(entryArg).href) {
    await main();
}
