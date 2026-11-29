// OMP extension: sounds' turn and context alerts on OMP's native events. OMP has no agent_settled: agent_end is the
// completion notification, and it also fires for a run that will continue (willContinue) or waits on async work
// (awaitingAsyncWork), which are not a settlement. OMP fires agent_start again when such a paused run resumes; that
// resume continues the same logical turn, so its start time, error and abort carry over, and only an agent_start after
// a terminal agent_end (or the first one) opens a new turn. The terminal agent_end plays the clip once; abort/error
// come from the finalized assistant message (message_end). A subagent run plays the tick; the main run plays done. OMP
// reports no rate limits, so only the context threshold alerts. Notifications and the terminal bell need a UI. Clips
// play with afplay, so on macOS only; a missing player is not an error.
import { settle } from "../core/alerts.mjs";
import { afplay, bell as ring } from "./play.mjs";
/** Register OMP event handlers for sounds turn and context alerts. */
export default function ompSoundsExtension(omp, deps = {}) {
    const play = deps.play ?? afplay;
    const bell = deps.bell ?? ring;
    const now = deps.now ?? Date.now;
    let started = now();
    let error = false;
    let aborted = false;
    let settled = false;
    let paused = false;
    let levels = {};
    omp.on("agent_start", () => {
        if (paused) {
            paused = false;
            return;
        }
        started = now();
        error = false;
        aborted = false;
        settled = false;
    });
    omp.on("message_end", (event) => {
        if (event.message?.role !== "assistant")
            return;
        if (event.message.stopReason === "error")
            error = true;
        if (event.message.stopReason === "aborted")
            aborted = true;
    });
    omp.on("session_compact", () => {
        levels = {};
    });
    omp.on("agent_end", (event, ctx) => {
        if (event.willContinue === true || event.awaitingAsyncWork === true) {
            paused = !settled;
            return;
        }
        paused = false;
        if (settled)
            return;
        settled = true;
        const result = settle({
            durationMs: now() - started,
            aborted,
            error,
            agentId: ctx.agent?.kind === "sub" ? (ctx.agent.id ?? "sub") : undefined,
            pct: ctx.getContextUsage?.()?.percent ?? null,
            before: levels,
        });
        levels = result.now;
        for (const clip of result.clips)
            play(clip);
        if (ctx.hasUI === true && ctx.ui !== undefined) {
            if (!aborted)
                bell();
            for (const text of result.notices)
                ctx.ui.notify(text, "info");
        }
    });
}
