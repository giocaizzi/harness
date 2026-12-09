import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, linkSync, readFileSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync, } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { normalizeObservation } from "../scripts/native-event-observer/normalize.mjs";
const script = fileURLToPath(new URL("../scripts/observe-native-events.mjs", import.meta.url));
const temporaryRoots = [];
const temporaryLinks = [];
after(() => {
    for (const root of temporaryRoots) {
        rmSync(root, { force: true, recursive: true });
    }
    for (const link of temporaryLinks) {
        try {
            unlinkSync(link);
        }
        catch {
            // The junction may have been removed as part of a failed test cleanup.
        }
    }
});
function isolatedEnvironment() {
    return {
        ...process.env,
        GUARD_OTEL: "off",
        GUARD_LIFECYCLE: "off",
        GUARD_STOP_CHECK: "off",
        GUARD_RESULT_GATE: "off",
        GUARD_PUSH_SCAN: "off",
        AGENT_RUN_EVENTS_FILE: "",
        HARNESS_MESH_DIR: join(tmpdir(), `observer-mesh-${String(process.pid)}`),
    };
}
function parseRecord(value) {
    const parsed = JSON.parse(value);
    assert.ok(typeof parsed === "object" && parsed !== null && !Array.isArray(parsed));
    const record = {};
    for (const [key, item] of Object.entries(parsed))
        record[key] = item;
    return record;
}
function prepare(harness) {
    const child = spawnSync(process.execPath, [script, "prepare", harness], {
        encoding: "utf8",
        env: isolatedEnvironment(),
        timeout: 5000,
    });
    assert.equal(child.status, 0, child.stderr);
    assert.equal(child.stdout.includes("Do not use an existing account"), true);
    const root = /^Observation root: (.+)$/m.exec(child.stdout)?.[1];
    assert.ok(root, child.stdout);
    temporaryRoots.push(root);
    return root;
}
function runRecord(harness, event, outputPath, input) {
    return spawnSync(process.execPath, [script, "record", harness, event, outputPath], {
        encoding: "utf8",
        env: isolatedEnvironment(),
        input,
        timeout: 5000,
    });
}
void test("normalization allowlists fields and notification metadata", () => {
    const record = normalizeObservation("copilot", "notification", {
        notificationType: "permission_prompt",
        state: "pending",
        prompt: "PRIVATE_PROMPT_MARKER",
        sessionId: "PRIVATE_SESSION_MARKER",
        error: "PRIVATE_ERROR_MARKER",
        toolInput: { command: "PRIVATE_COMMAND_MARKER" },
    }, "40a5ad43-3b59-4414-bdd1-fbc01ccf9356", 7, "2026-12-09T18:00:00.000Z");
    assert.deepEqual(record, {
        observationId: "40a5ad43-3b59-4414-bdd1-fbc01ccf9356",
        sequence: 7,
        time: "2026-12-09T18:00:00.000Z",
        harness: "copilot",
        event: "notification",
        notificationType: "permission_prompt",
        notificationState: "pending",
    });
});
void test("normalization rejects unknown events and invalid metadata", () => {
    const metadata = [
        "40a5ad43-3b59-4414-bdd1-fbc01ccf9356",
        1,
        "2026-12-09T18:00:00.000Z",
    ];
    assert.equal(normalizeObservation("claude", "PreToolUse", {}, ...metadata), undefined);
    assert.equal(normalizeObservation("claude", "SessionStart", null, ...metadata), undefined);
    assert.equal(normalizeObservation("copilot", "notification", { type: "PRIVATE_UNKNOWN_MARKER" }, ...metadata), undefined);
});
void test("Windows prepare emits timeout-bounded, verdict-neutral hooks", () => {
    if (process.platform !== "win32")
        return;
    const claudeRoot = prepare("claude");
    const claude = parseRecord(readFileSync(join(claudeRoot, "claude-settings.json"), "utf8"));
    const claudeHooksRecord = parseRecord(JSON.stringify(claude.hooks));
    const claudeHooks = Object.values(claudeHooksRecord);
    assert.deepEqual(Object.keys(claudeHooksRecord).sort(), [
        "Notification",
        "PostToolUseFailure",
        "SessionEnd",
        "SessionStart",
        "Stop",
        "UserPromptSubmit",
    ]);
    for (const eventHooks of claudeHooks) {
        if (!Array.isArray(eventHooks))
            throw new Error("expected hook groups");
        for (const group of eventHooks) {
            const hookGroup = parseRecord(JSON.stringify(group));
            const innerHooks = hookGroup.hooks;
            if (!Array.isArray(innerHooks))
                throw new Error("expected command hooks");
            for (const entry of innerHooks) {
                const hook = parseRecord(JSON.stringify(entry));
                assert.deepEqual(Object.keys(hook).sort(), [
                    "command",
                    "timeout",
                    "type",
                ]);
                assert.equal(hook.type, "command");
                assert.ok(typeof hook.timeout === "number" &&
                    hook.timeout > 0 &&
                    hook.timeout <= 3);
                assert.match(String(hook.command), /record claude /);
            }
        }
    }
    const copilotRoot = prepare("copilot");
    const copilot = parseRecord(readFileSync(join(copilotRoot, "copilot-home", "hooks", "hooks.json"), "utf8"));
    assert.equal(copilot.version, 1);
    const copilotHooks = parseRecord(JSON.stringify(copilot.hooks));
    assert.deepEqual(Object.keys(copilotHooks).sort(), [
        "agentStop",
        "errorOccurred",
        "notification",
        "sessionEnd",
        "sessionStart",
        "userPromptSubmitted",
    ]);
    for (const eventHooks of Object.values(copilotHooks)) {
        if (!Array.isArray(eventHooks))
            throw new Error("expected Copilot hooks");
        for (const entry of eventHooks) {
            const hook = parseRecord(JSON.stringify(entry));
            assert.deepEqual(Object.keys(hook).sort(), [
                "powershell",
                "timeoutSec",
                "type",
            ]);
            assert.equal(hook.type, "command");
            assert.ok(typeof hook.timeoutSec === "number" &&
                hook.timeoutSec > 0 &&
                hook.timeoutSec <= 3);
            assert.match(String(hook.powershell), /record copilot /);
        }
    }
});
void test("Windows generated hook commands run locally with benign input", () => {
    if (process.platform !== "win32")
        return;
    const claudeRoot = prepare("claude");
    const claudeSettings = parseRecord(readFileSync(join(claudeRoot, "claude-settings.json"), "utf8"));
    const claudeHookGroups = parseRecord(JSON.stringify(claudeSettings.hooks));
    const claudeSessionStart = claudeHookGroups.SessionStart;
    if (!Array.isArray(claudeSessionStart)) {
        throw new Error("expected Claude SessionStart hook");
    }
    const claudeGroup = parseRecord(JSON.stringify(claudeSessionStart[0]));
    if (!Array.isArray(claudeGroup.hooks)) {
        throw new Error("expected Claude command hook");
    }
    const claudeCommand = String(parseRecord(JSON.stringify(claudeGroup.hooks[0])).command);
    const claudeBatch = join(claudeRoot, "run-hook.cmd");
    writeFileSync(claudeBatch, `@echo off\r\n${claudeCommand}\r\n`);
    const claudeResult = spawnSync(process.env.ComSpec ?? "cmd.exe", ["/d", "/c", claudeBatch], {
        encoding: "utf8",
        env: isolatedEnvironment(),
        input: JSON.stringify({ prompt: "PRIVATE_BENIGN_MARKER" }),
        timeout: 5000,
    });
    assert.equal(claudeResult.status, 0, claudeResult.stderr);
    assert.equal(claudeResult.stdout, "");
    const claudeOutput = readFileSync(join(claudeRoot, "observations.ndjson"), "utf8");
    assert.equal(claudeOutput.includes("PRIVATE_BENIGN_MARKER"), false);
    assert.equal(parseRecord(claudeOutput.trim()).event, "SessionStart");
    const copilotRoot = prepare("copilot");
    const copilotConfig = parseRecord(readFileSync(join(copilotRoot, "copilot-home", "hooks", "hooks.json"), "utf8"));
    const copilotHooks = parseRecord(JSON.stringify(copilotConfig.hooks));
    const copilotSessionStart = copilotHooks.sessionStart;
    if (!Array.isArray(copilotSessionStart)) {
        throw new Error("expected Copilot sessionStart hook");
    }
    const copilotCommand = String(parseRecord(JSON.stringify(copilotSessionStart[0])).powershell);
    const copilotResult = spawnSync("pwsh", ["-NoProfile", "-Command", copilotCommand], {
        encoding: "utf8",
        env: isolatedEnvironment(),
        input: JSON.stringify({ prompt: "PRIVATE_BENIGN_MARKER" }),
        timeout: 5000,
    });
    assert.equal(copilotResult.status, 0, copilotResult.stderr);
    assert.equal(copilotResult.stdout, "");
    const copilotOutput = readFileSync(join(copilotRoot, "observations.ndjson"), "utf8");
    assert.equal(copilotOutput.includes("PRIVATE_BENIGN_MARKER"), false);
    assert.equal(parseRecord(copilotOutput.trim()).event, "sessionStart");
});
void test("Windows record child writes sanitized NDJSON with empty stdout", () => {
    if (process.platform !== "win32")
        return;
    const root = prepare("claude");
    const output = join(root, "observations.ndjson");
    const child = runRecord("claude", "SessionStart", output, JSON.stringify({
        session_id: "PRIVATE_SESSION_MARKER",
        cwd: "PRIVATE_PATH_MARKER",
        prompt: "PRIVATE_PROMPT_MARKER",
        error: "PRIVATE_ERROR_MARKER",
    }));
    assert.equal(child.status, 0, child.stderr);
    assert.equal(child.stdout, "");
    const content = readFileSync(output, "utf8");
    assert.equal(content.endsWith("\n"), true);
    for (const marker of [
        "PRIVATE_SESSION_MARKER",
        "PRIVATE_PATH_MARKER",
        "PRIVATE_PROMPT_MARKER",
        "PRIVATE_ERROR_MARKER",
    ]) {
        assert.equal(content.includes(marker), false);
    }
    const manifest = parseRecord(readFileSync(join(root, "manifest.json"), "utf8"));
    const record = parseRecord(content.trim());
    assert.deepEqual(record, {
        observationId: manifest.observationId,
        sequence: 1,
        time: record.time,
        harness: "claude",
        event: "SessionStart",
    });
});
void test("Windows record refuses an arbitrary pre-existing output file", () => {
    if (process.platform !== "win32")
        return;
    const root = prepare("copilot");
    const outsideDirectory = join(root, "outside");
    mkdirSync(outsideDirectory);
    const outside = join(outsideDirectory, "keep.txt");
    writeFileSync(outside, "UNCHANGED_PRIVATE_MARKER", { flag: "wx" });
    const child = runRecord("copilot", "sessionStart", outside, JSON.stringify({ sessionId: "PRIVATE_SESSION_MARKER" }));
    assert.equal(child.status, 0, child.stderr);
    assert.equal(child.stdout, "");
    assert.equal(readFileSync(outside, "utf8"), "UNCHANGED_PRIVATE_MARKER");
    assert.equal(readFileSync(join(root, "observations.ndjson"), "utf8"), "");
});
void test("Windows record drops tampered output", () => {
    if (process.platform !== "win32")
        return;
    const root = prepare("claude");
    const output = join(root, "observations.ndjson");
    writeFileSync(output, "PRIVATE_PREEXISTING_MARKER\n");
    const child = runRecord("claude", "SessionStart", output, JSON.stringify({ session_id: "PRIVATE_SESSION_MARKER" }));
    assert.equal(child.status, 0, child.stderr);
    assert.equal(child.stdout, "");
    assert.equal(readFileSync(output, "utf8"), "PRIVATE_PREEXISTING_MARKER\n");
});
void test("Windows record refuses hard-linked output", () => {
    if (process.platform !== "win32")
        return;
    const root = prepare("claude");
    const output = join(root, "observations.ndjson");
    const original = join(root, "observations-original.ndjson");
    const sentinel = join(root, "existing.txt");
    writeFileSync(sentinel, "UNCHANGED_PRIVATE_MARKER", { flag: "wx" });
    renameSync(output, original);
    linkSync(sentinel, output);
    const child = runRecord("claude", "SessionStart", output, JSON.stringify({ session_id: "PRIVATE_SESSION_MARKER" }));
    assert.equal(child.status, 0, child.stderr);
    assert.equal(child.stdout, "");
    assert.equal(readFileSync(sentinel, "utf8"), "UNCHANGED_PRIVATE_MARKER");
});
void test("Windows record refuses a directory reparse point", () => {
    if (process.platform !== "win32")
        return;
    const root = prepare("claude");
    const link = join(tmpdir(), `native-event-observation-junction-${randomUUID()}`);
    temporaryLinks.push(link);
    symlinkSync(root, link, "junction");
    const child = runRecord("claude", "SessionEnd", join(link, "observations.ndjson"), "{}");
    assert.equal(child.status, 0, child.stderr);
    assert.equal(child.stdout, "");
    assert.equal(readFileSync(join(root, "observations.ndjson"), "utf8"), "");
});
void test("Windows record drops oversized input and does not append", () => {
    if (process.platform !== "win32")
        return;
    const root = prepare("claude");
    const output = join(root, "observations.ndjson");
    const child = runRecord("claude", "SessionStart", output, Buffer.alloc(64 * 1024 + 1, 0x61));
    assert.equal(child.status, 0, child.stderr);
    assert.equal(child.stdout, "");
    assert.equal(readFileSync(output, "utf8"), "");
    assert.ok(child.stderr.length <= 160);
});
void test("Windows record drops append beyond the one-megabyte cap", () => {
    if (process.platform !== "win32")
        return;
    const root = prepare("claude");
    const output = join(root, "observations.ndjson");
    const manifest = parseRecord(readFileSync(join(root, "manifest.json"), "utf8"));
    const observationId = String(manifest.observationId);
    const time = "2026-12-09T18:00:00.000Z";
    const limit = 1024 * 1024;
    const lines = [];
    let size = 0;
    for (let sequence = 1;; sequence += 1) {
        const line = JSON.stringify({
            observationId,
            sequence,
            time,
            harness: "claude",
            event: "SessionStart",
        });
        const lineBytes = Buffer.byteLength(`${line}\n`);
        if (size + lineBytes > limit)
            break;
        lines.push(line);
        size += lineBytes;
    }
    writeFileSync(output, `${lines.join("\n")}\n`);
    assert.ok(size <= limit);
    const child = runRecord("claude", "SessionStart", output, JSON.stringify({ session_id: "PRIVATE_SESSION_MARKER" }));
    assert.equal(child.status, 0, child.stderr);
    assert.equal(child.stdout, "");
    assert.equal(readFileSync(output).byteLength, size);
});
void test("Windows record child drops stdin past its deadline", async () => {
    if (process.platform !== "win32")
        return;
    const root = prepare("copilot");
    const child = spawn(process.execPath, [
        script,
        "record",
        "copilot",
        "sessionStart",
        join(root, "observations.ndjson"),
    ], {
        env: isolatedEnvironment(),
        stdio: ["pipe", "pipe", "pipe"],
    });
    assert.ok(child.stdout);
    assert.ok(child.stderr);
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
        stdout += chunk;
    });
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk) => {
        stderr += chunk;
    });
    const exit = new Promise((resolveExit, rejectExit) => {
        child.once("error", rejectExit);
        child.once("exit", (code) => {
            resolveExit(code);
        });
    });
    const code = await exit;
    assert.equal(code, 0);
    assert.equal(stdout, "");
    assert.ok(stderr.length <= 160);
    assert.equal(readFileSync(join(root, "observations.ndjson"), "utf8"), "");
});
void test("prepare and record dispatch are refused outside Windows", () => {
    if (process.platform === "win32")
        return;
    const prepared = spawnSync(process.execPath, [script, "prepare", "claude"], {
        encoding: "utf8",
        env: isolatedEnvironment(),
        timeout: 5000,
    });
    assert.notEqual(prepared.status, 0);
    assert.equal(prepared.stdout, "");
    const recorded = spawnSync(process.execPath, [script, "record", "claude", "SessionStart", "unused"], {
        encoding: "utf8",
        env: isolatedEnvironment(),
        input: "{}",
        timeout: 5000,
    });
    assert.equal(recorded.status, 0);
    assert.equal(recorded.stdout, "");
});
