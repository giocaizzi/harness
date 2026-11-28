// SessionStart hook: keep the machine awake while the harness runs. One detached keeper per harness process,
// tied to its pid, so it ends with the session: macOS caffeinate -w, Linux systemd-inhibit around tail --pid,
// Windows SetThreadExecutionState held by a PowerShell that waits on the pid. No tool for it: skip.
import { keepAwake, launchDetached } from "../runtime/services/awake.mjs";
import { pathToFileURL } from "node:url";
import { pluginDataDir } from "../runtime/services/data.mjs";
const entryArg = process.argv[1];
if (entryArg && import.meta.url === pathToFileURL(entryArg).href) {
    try {
        const dataDir = pluginDataDir();
        keepAwake({ dataDir, launch: launchDetached });
    }
    catch {
        // never block a session start
    }
}
