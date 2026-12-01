#!/usr/bin/env node
// Claude Code's wake hook (`asyncRewake` in hooks.json): `node wake.mjs [--harness=<name>]` reads the payload on
// stdin, watches the session's inbox in the background, and exits 2 with the mail on stderr to wake the session. Any
// other outcome, an error included, is exit 0 with nothing printed: a hook must never fail a turn.
import { pathToFileURL } from "node:url";
import { runWakeHook } from "../adapters/claude-wake.mjs";
import { harnessOf } from "../adapters/command.mjs";
import { openMesh } from "../runtime/create.mjs";
import { readPayload } from "../runtime/stdin.mjs";
async function main() {
    if (process.env.HARNESS_MESH === "off")
        return 0;
    const harness = harnessOf(process.argv, process.env);
    // Not Claude Code: no `asyncRewake`, so the harness would wait on this hook. Leave before reading anything.
    if (harness !== "claude")
        return 0;
    try {
        const opened = openMesh();
        if (!opened.ok)
            return 0;
        const text = await readPayload();
        const payload = text.trim() === "" ? {} : JSON.parse(text);
        const result = await runWakeHook({
            ...opened.value,
            parentPid: process.ppid,
            platform: process.platform,
            cwd: process.cwd(),
        }, harness, payload, {
            env: process.env,
            selfPid: process.pid,
            onSignal: (stop) => {
                for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"]) {
                    process.once(signal, stop);
                }
            },
        });
        if (result.code === 2) {
            // Flushed before the exit below: a pipe write can be asynchronous, and the wake text is the whole point.
            await new Promise((resolve) => {
                process.stderr.write(result.stderr, () => {
                    resolve();
                });
            });
        }
        return result.code;
    }
    catch {
        return 0;
    }
}
const entry = process.argv[1];
if (entry !== undefined && import.meta.url === pathToFileURL(entry).href) {
    process.exitCode = await main();
    // A watcher that has left holds nothing worth waiting for: no stray handle may keep it running.
    process.exit();
}
