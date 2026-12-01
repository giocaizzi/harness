// pi extension: joins the mesh on `session_start`, leaves on `session_shutdown`, and hands peer mail to the model on
// the next `input` (a prompt) and after each tool result. Loaded from the root package.json (`pi.extensions`).
// A `subagent` child (it carries GUARD_PARENT_SESSION) belongs to its parent's session and stays out of the mesh.
//
// Wake: direct mail that reaches an idle session starts a turn by itself, through `sendMessage` (a custom message,
// so it never passes the `input` hook and is never stored as the user's own prompt) with `triggerTurn` and
// `deliverAs: "followUp"`: idle, it starts a turn; if a run started in between, it waits until the run has no more
// tool calls (`steer` would cut into the run).
import { InProcessSession } from "./inprocess.mjs";
/** Register the mesh's pi handlers. */
export default function meshExtension(pi, deps = {}) {
    const env = deps.env ?? process.env;
    if (env.GUARD_PARENT_SESSION !== undefined)
        return;
    const session = new InProcessSession("pi", deps);
    // The latest handler context, for `isIdle` when the watcher fires outside any handler.
    let context = null;
    pi.on("session_start", (_event, ctx) => {
        context = ctx;
        session.start(ctx.cwd);
        const send = pi.sendMessage;
        if (send === undefined)
            return;
        session.armWake({
            deliver: (text) => {
                send.call(pi, { customType: "mesh-peer-input", content: text, display: true }, { triggerTurn: true, deliverAs: "followUp" });
            },
            canWake: () => context?.isIdle?.() ?? true,
        });
    });
    pi.on("session_shutdown", () => {
        session.end();
    });
    pi.on("input", (event) => {
        const mail = session.receive("prompt");
        return mail === ""
            ? { action: "continue" }
            : { action: "transform", text: `${mail}\n\n${event.text ?? ""}` };
    });
    pi.on("tool_result", (event, ctx) => {
        if (ctx !== undefined)
            context = ctx;
        const mail = session.receive("tool");
        return mail === ""
            ? undefined
            : { content: [...(event.content ?? []), { type: "text", text: mail }] };
    });
}
