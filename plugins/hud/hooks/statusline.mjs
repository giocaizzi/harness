// Claude Code's status lines, one script: `node statusline.mjs claude` for the two-line prompt (`statusLine.command`:
// session, model and effort, context, rate-limit windows, cost; path, git), `node statusline.mjs subagent` for the
// agent-panel rows (`subagentStatusLine.command`). Claude Code pipes its session status as JSON on stdin.
import { claudeStatusline, subagentRows, } from "../core/statusline.mjs";
import { gitState } from "../adapters/git-state.mjs";
import { join } from "node:path";
import { tmpdir, homedir } from "node:os";
import { pathToFileURL } from "node:url";
import { readFileSync, writeFileSync } from "node:fs";
const effortFile = (session) => join(tmpdir(), `hud-effort-${session.replace(/[^\w-]/g, "")}`);
if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
    try {
        const status = JSON.parse(readFileSync(0, "utf8") || "{}");
        if (process.argv[2] === "claude") {
            const cwd = status.workspace?.current_dir ?? status.cwd;
            const home = homedir();
            if (status.session_id && status.effort?.level) {
                writeFileSync(effortFile(status.session_id), status.effort.level);
            }
            process.stdout.write(claudeStatusline(status, {
                git: cwd ? gitState(cwd) : undefined,
                now: Math.floor(Date.now() / 1000),
                home,
            }));
        }
        else if (process.argv[2] === "subagent") {
            let session;
            try {
                session = status.session_id
                    ? readFileSync(effortFile(status.session_id), "utf8")
                    : undefined;
            }
            catch {
                // no main status line drawn yet
            }
            process.stdout.write(subagentRows(status, Date.now(), {
                forced: process.env.CLAUDE_CODE_EFFORT_LEVEL ?? undefined,
                session: status.effort?.level ?? session,
            }));
        }
    }
    catch {
        // print nothing
    }
}
