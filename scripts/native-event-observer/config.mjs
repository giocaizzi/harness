import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { OBSERVER_EVENTS } from "./normalize.mjs";
import { createObservationOutput, writeJsonExclusive } from "./storage.mjs";
function windowsCommandQuote(value) {
    return `"${value}"`;
}
function powershellQuote(value) {
    return `'${value.replaceAll("'", "''")}'`;
}
function claudeSettings(scriptPath, outputPath) {
    const hooks = Object.fromEntries(OBSERVER_EVENTS.claude.map((event) => [
        event,
        [
            {
                hooks: [
                    {
                        type: "command",
                        command: [
                            windowsCommandQuote(process.execPath),
                            windowsCommandQuote(scriptPath),
                            "record",
                            "claude",
                            event,
                            windowsCommandQuote(outputPath),
                        ].join(" "),
                        timeout: 3,
                    },
                ],
            },
        ],
    ]));
    return { hooks };
}
function copilotHooks(scriptPath, outputPath) {
    const hooks = Object.fromEntries(OBSERVER_EVENTS.copilot.map((event) => [
        event,
        [
            {
                type: "command",
                powershell: [
                    "&",
                    powershellQuote(process.execPath),
                    powershellQuote(scriptPath),
                    "record",
                    "copilot",
                    event,
                    powershellQuote(outputPath),
                ].join(" "),
                timeoutSec: 3,
            },
        ],
    ]));
    return { version: 1, hooks };
}
export function prepare(harness) {
    if (process.platform !== "win32") {
        throw new Error("Windows only");
    }
    const { root, outputPath } = createObservationOutput(harness);
    const scriptPath = fileURLToPath(new URL("../observe-native-events.mjs", import.meta.url));
    if (harness === "claude") {
        writeJsonExclusive(join(root, "claude-settings.json"), claudeSettings(scriptPath, outputPath));
        process.stdout.write([
            "Windows-only disposable native-event observation prepared.",
            `Observation root: ${root}`,
            `Claude per-session settings: ${join(root, "claude-settings.json")}`,
            `Local NDJSON output: ${outputPath}`,
            'Per-session only: claude --settings "<settings path>"',
            "Do not use an existing account or provider.",
            "Use only an explicitly isolated, account-free test environment.",
            "If unavailable, do not launch.",
            "No CLI launched; trust was not auto-accepted; native UI is unverified.",
            "Delete this disposable directory when finished.",
        ].join("\n") + "\n");
        return root;
    }
    const copilotHome = join(root, "copilot-home");
    const hooksDirectory = join(copilotHome, "hooks");
    mkdirSync(copilotHome, { mode: 0o700 });
    mkdirSync(hooksDirectory, { mode: 0o700 });
    writeJsonExclusive(join(hooksDirectory, "hooks.json"), copilotHooks(scriptPath, outputPath));
    process.stdout.write([
        "Windows-only disposable native-event observation prepared.",
        `Observation root: ${root}`,
        `Throwaway COPILOT_HOME: ${copilotHome}`,
        `Copilot hooks config: ${join(hooksDirectory, "hooks.json")}`,
        `Local NDJSON output: ${outputPath}`,
        `$env:COPILOT_HOME = ${powershellQuote(copilotHome)}`,
        "Set COPILOT_HOME in this PowerShell session only.",
        "Do not use an existing account or provider.",
        "Use only an explicitly isolated, account-free test environment.",
        "If unavailable, do not launch.",
        "No CLI launched; trust was not auto-accepted; native UI is unverified.",
        "Delete this disposable directory when finished.",
    ].join("\n") + "\n");
    return root;
}
