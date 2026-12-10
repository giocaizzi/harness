import { readBoundedStdin } from "./stdin.mjs";
import { normalizeObservation, isObserverHarness } from "./normalize.mjs";
import { prepare } from "./config.mjs";
import { addRecord, hasObservationLock, readOwnedOutput } from "./storage.mjs";
function writeDiagnostic(message) {
    process.stderr.write(`observer: dropped (${message})\n`);
}
async function record(harness, event, outputArgument) {
    if (process.platform !== "win32") {
        writeDiagnostic("Windows only");
        return;
    }
    if (!isObserverHarness(harness)) {
        writeDiagnostic("invalid event configuration");
        return;
    }
    const owned = readOwnedOutput(outputArgument);
    if (owned?.harness !== harness) {
        writeDiagnostic("unsafe output");
        return;
    }
    const input = await readBoundedStdin();
    if (!input.ok) {
        writeDiagnostic(input.reason);
        return;
    }
    let payload;
    try {
        payload = JSON.parse(input.bytes.toString("utf8"));
    }
    catch {
        writeDiagnostic("invalid payload");
        return;
    }
    const candidate = normalizeObservation(harness, event, payload, owned.observationId, 1, new Date().toISOString());
    if (candidate === undefined) {
        writeDiagnostic("event not allowlisted");
        return;
    }
    if (!addRecord(owned, candidate)) {
        writeDiagnostic(hasObservationLock(owned) ? "output busy or capped" : "unsafe output");
    }
}
function usage() {
    return [
        "Usage:",
        "  node scripts/observe-native-events.mjs prepare claude|copilot",
        "  node scripts/observe-native-events.mjs record claude|copilot " +
            "<event> <owned-output-file>",
    ].join("\n");
}
export async function runObserver(args) {
    const [action, harness, event, outputPath] = args;
    const selectedHarness = harness ?? "";
    if (action === "prepare" &&
        args.length === 2 &&
        isObserverHarness(selectedHarness)) {
        try {
            prepare(selectedHarness);
            return 0;
        }
        catch {
            process.stderr.write("observer: preparation failed\n");
            return 1;
        }
    }
    if (action === "record" &&
        harness !== undefined &&
        event !== undefined &&
        outputPath !== undefined &&
        args.length === 4) {
        try {
            await record(harness, event, outputPath);
            return 0;
        }
        catch {
            writeDiagnostic("recording failed");
            return 0;
        }
    }
    process.stderr.write(`${usage()}\n`);
    return 2;
}
