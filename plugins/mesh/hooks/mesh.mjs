#!/usr/bin/env node
// Command hook for Claude Code, Copilot CLI, VS Code Copilot, Codex and Antigravity: one hooks.json, one script.
// `node mesh.mjs <Event> [--harness=<name>]` reads the payload on stdin and answers on stdout. It never fails: a hook
// that exits non-zero can block a turn, and the mesh is never worth that.
import { pathToFileURL } from "node:url";
import { handleCommand, harnessOf } from "../adapters/command.mjs";
import { openMesh } from "../runtime/create.mjs";
import { readPayload } from "../runtime/stdin.mjs";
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
