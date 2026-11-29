#!/usr/bin/env node
// Command hook for Claude Code, Copilot CLI, VS Code Copilot, Codex and Antigravity: one hooks.json, one script.
// `node mesh.mjs <Event> [--harness=<name>]` reads the payload on stdin and answers on stdout. It never fails: a hook
// that exits non-zero can block a turn, and the mesh is never worth that.
import { pathToFileURL } from "node:url";
import { handleCommand } from "../adapters/command.mjs";
import { openMesh } from "../runtime/create.mjs";
const HARNESSES = new Set([
    "claude",
    "copilot",
    "vscode",
    "codex",
    "antigravity",
]);
const STDIN_DEADLINE_MS = 3000;
function readPayload() {
    return new Promise((resolve) => {
        if (process.stdin.isTTY) {
            resolve("");
            return;
        }
        const chunks = [];
        const finish = () => {
            clearTimeout(timer);
            // Past the deadline the listener and the handle must not keep the hook alive.
            process.stdin.removeAllListeners();
            process.stdin.pause();
            process.stdin.unref();
            resolve(Buffer.concat(chunks).toString("utf8"));
        };
        const timer = setTimeout(finish, STDIN_DEADLINE_MS);
        process.stdin.on("data", (chunk) => chunks.push(chunk));
        process.stdin.on("end", finish);
        process.stdin.on("error", finish);
    });
}
/** The harness the hook runs for: `--harness=`, else what the plugin environment says (the guard's convention). */
export function harnessOf(argv, env) {
    const flag = argv
        .find((arg) => arg.startsWith("--harness="))
        ?.slice("--harness=".length)
        .toLowerCase();
    if (flag !== undefined && HARNESSES.has(flag))
        return flag;
    // Copilot CLI sets the Claude variables too (it runs Claude-format plugins), so its own come first.
    if (env.COPILOT_PLUGIN_DATA !== undefined)
        return "copilot";
    if (env.CLAUDE_PLUGIN_DATA !== undefined)
        return "claude";
    if (env.CLAUDE_PLUGIN_ROOT !== undefined)
        return "vscode";
    return "claude";
}
async function main() {
    if (process.env.HARNESS_MESH === "off")
        return;
    try {
        const opened = openMesh();
        if (!opened.ok)
            return;
        const text = await readPayload();
        const payload = text.trim() === "" ? {} : JSON.parse(text);
        const event = process.argv.slice(2).find((arg) => !arg.startsWith("--"));
        const out = handleCommand({
            ...opened.value,
            parentPid: process.ppid,
            platform: process.platform,
            cwd: process.cwd(),
        }, harnessOf(process.argv, process.env), event, payload);
        if (out !== "")
            process.stdout.write(out);
    }
    catch {
        // fail open: no mesh this turn
    }
}
const entry = process.argv[1];
if (entry !== undefined && import.meta.url === pathToFileURL(entry).href) {
    await main();
}
