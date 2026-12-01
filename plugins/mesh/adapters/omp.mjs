// OMP extension: joins the mesh on `session_start`, leaves on `session_shutdown`, hands peer mail to the model before
// each prompt (`before_agent_start` returns it as a message) and after each tool call (`tool_result` returns passive
// `additionalContext`). OMP loads the factory once per session and once per child, so a child (`ctx.agent.kind` is
// `sub`) never joins: it shares its parent's session.
//
// `before_agent_start` may run again for one prompt when the host retries its preparation, and a drain is not
// repeatable, so the message of a prompt is kept for a few seconds and returned again for the same prompt.
//
// Wake: direct mail that reaches an idle session starts a turn by itself. The watcher hands the mail to
// `sendMessage` as a custom message (attributed to an agent, never the user) with `triggerTurn` and `deliverAs:
// "followUp"`: idle, it starts a turn; if a run started in between, it waits behind that run and never interrupts
// its tools (`aside` would end a running `wait`, `steer` would cut into the run).
import { InProcessSession } from "./inprocess.mjs";
const RETRY_WINDOW_MS = 5000;
const CUSTOM_TYPE = "mesh-peer-input";
const isChild = (ctx) => ctx?.agent?.kind === "sub";
const peerMessage = (content) => ({
    customType: CUSTOM_TYPE,
    content,
    display: true,
    attribution: "agent",
});
/** Register the mesh's OMP handlers. */
export default function meshExtension(omp, deps = {}) {
    const session = new InProcessSession("omp", deps);
    const now = deps.now ?? Date.now;
    let last = null;
    // The latest handler context of the session, for `isIdle` when the watcher fires outside any handler.
    let context = null;
    const seen = (ctx) => {
        if (ctx !== undefined && !isChild(ctx))
            context = ctx;
    };
    omp.on("session_start", (_event, ctx) => {
        if (isChild(ctx))
            return;
        seen(ctx);
        session.start(ctx.cwd);
        const send = omp.sendMessage;
        if (send === undefined)
            return;
        session.armWake({
            deliver: (text) => {
                send.call(omp, peerMessage(text), {
                    triggerTurn: true,
                    deliverAs: "followUp",
                });
            },
            canWake: () => context?.isIdle?.() ?? true,
        });
    });
    omp.on("session_shutdown", (_event, ctx) => {
        if (!isChild(ctx))
            session.end();
    });
    omp.on("before_agent_start", (event, ctx) => {
        seen(ctx);
        if (event.reason === "revive")
            return undefined;
        const prompt = event.prompt ?? "";
        if (last !== null &&
            last.prompt === prompt &&
            now() - last.at < RETRY_WINDOW_MS) {
            return { message: last.message };
        }
        const mail = session.receive("prompt");
        if (mail === "")
            return undefined;
        const message = peerMessage(mail);
        last = { prompt, at: now(), message };
        return { message };
    });
    omp.on("tool_result", (_event, ctx) => {
        if (isChild(ctx))
            return undefined;
        seen(ctx);
        const mail = session.receive("tool");
        return mail === "" ? undefined : { additionalContext: mail };
    });
}
