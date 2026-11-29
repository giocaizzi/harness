// pi extension: joins the mesh on `session_start`, leaves on `session_shutdown`, and hands peer mail to the model on
// the next `input` (a prompt) and after each tool result. Loaded from the root package.json (`pi.extensions`).
// A `subagent` child (it carries GUARD_PARENT_SESSION) belongs to its parent's session and stays out of the mesh.

import { InProcessSession, type InProcessDeps } from "./inprocess.mjs";

export interface PiContext {
  cwd: string;
}

export interface PiInputEvent {
  text?: string;
}

export interface PiToolResultEvent {
  content?: { text?: string; type: string }[];
}

export interface PiApi {
  on(
    event: "session_start",
    handler: (e: unknown, ctx: PiContext) => void,
  ): void;
  on(event: "session_shutdown", handler: () => void): void;
  on(
    event: "input",
    handler: (e: PiInputEvent) => { action: string; text?: string },
  ): void;
  on(
    event: "tool_result",
    handler: (
      e: PiToolResultEvent,
    ) => { content: { text?: string; type: string }[] } | undefined,
  ): void;
}

/** Register the mesh's pi handlers. */
export default function meshExtension(
  pi: PiApi,
  deps: InProcessDeps = {},
): void {
  const env = deps.env ?? process.env;
  if (env.GUARD_PARENT_SESSION !== undefined) return;
  const session = new InProcessSession("pi", deps);
  pi.on("session_start", (_event, ctx) => {
    session.start(ctx.cwd);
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
  pi.on("tool_result", (event) => {
    const mail = session.receive("tool");
    return mail === ""
      ? undefined
      : { content: [...(event.content ?? []), { type: "text", text: mail }] };
  });
}
