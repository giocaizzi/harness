// OMP extension: joins the mesh on `session_start`, leaves on `session_shutdown`, hands peer mail to the model before
// each prompt (`before_agent_start` returns it as a message) and after each tool call (`tool_result` returns passive
// `additionalContext`). OMP loads the factory once per session and once per child, so a child (`ctx.agent.kind` is
// `sub`) never joins: it shares its parent's session.
//
// `before_agent_start` may run again for one prompt when the host retries its preparation, and a drain is not
// repeatable, so the message of a prompt is kept for a few seconds and returned again for the same prompt.
import { InProcessSession } from "./inprocess.mjs";
const RETRY_WINDOW_MS = 5000;
const isChild = (ctx) => ctx.agent?.kind === "sub";
/** Register the mesh's OMP handlers. */
export default function meshExtension(omp, deps = {}) {
    const session = new InProcessSession("omp", deps);
    const now = deps.now ?? Date.now;
    let last = null;
    omp.on("session_start", (_event, ctx) => {
        if (!isChild(ctx))
            session.start(ctx.cwd);
    });
    omp.on("session_shutdown", (_event, ctx) => {
        if (!isChild(ctx))
            session.end();
    });
    omp.on("before_agent_start", (event) => {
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
        const message = {
            customType: "mesh-peer-input",
            content: mail,
            display: true,
            attribution: "agent",
        };
        last = { prompt, at: now(), message };
        return { message };
    });
    omp.on("tool_result", (_event, ctx) => {
        if (isChild(ctx))
            return undefined;
        const mail = session.receive("tool");
        return mail === "" ? undefined : { additionalContext: mail };
    });
}
