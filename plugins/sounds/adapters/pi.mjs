// pi extension: sounds' turn and context alerts on pi's events. A finished run plays its clip and, after a minute or
// on an error, raises a notification (ctx.ui.notify); a run not aborted rings the terminal bell; the context crossing 80% and 90% raises one each. The clips and
// thresholds are the Claude plugin's defaults (pi has no per-plugin settings). A dialog that waits on the person
// (`ui_prompt_start`, around any `ctx.ui` prompt, the guard's risky-command confirm included) plays the needs-input
// chime and rings the bell. Clips play with afplay, so on macOS only, as in Claude Code. Loaded from the root
// package.json.
import { CLIPS, settle } from "../core/alerts.mjs";
import { afplay, bell as ring } from "./play.mjs";
/** Register pi extension event handlers for sounds turn and context alerts. */
export default function soundsExtension(pi, deps = {}) {
    const play = deps.play ?? afplay;
    const bell = deps.bell ?? ring;
    let started = Date.now();
    let error = false;
    let levels = {};
    pi.on("agent_start", () => {
        started = Date.now();
        error = false;
    });
    pi.on("message_end", (event) => {
        if (event.message?.stopReason === "error")
            error = true;
    });
    pi.on("session_compact", () => {
        levels = {};
    });
    // pi coalesces nested prompts into one waiting span, so a dialog chimes once.
    pi.on("ui_prompt_start", (_event, ctx) => {
        const clip = CLIPS.soundNeedsInput;
        if (clip !== null)
            play(clip);
        if (ctx.hasUI)
            bell();
    });
    pi.on("agent_settled", (event, ctx) => {
        const result = settle({
            durationMs: Date.now() - started,
            aborted: event.aborted,
            error,
            pct: ctx.getContextUsage?.()?.percent ?? null,
            before: levels,
        });
        levels = result.now;
        for (const clip of result.clips)
            play(clip);
        if (ctx.hasUI && !event.aborted)
            bell();
        if (ctx.hasUI) {
            for (const text of result.notices)
                ctx.ui.notify(text, "info");
        }
    });
}
