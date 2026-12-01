// pi extension: joins the mesh on `session_start`, leaves on `session_shutdown`, and hands peer mail to the model on
// the next `input` (a prompt) and after each tool result. Loaded from the root package.json (`pi.extensions`).
// A `subagent` child (it carries GUARD_PARENT_SESSION) belongs to its parent's session and stays out of the mesh.
//
// Wake: direct mail that reaches an idle session starts a turn by itself, through `sendMessage` (a custom message,
// so it never passes the `input` hook and is never stored as the user's own prompt) with `triggerTurn` and
// `deliverAs: "followUp"`: idle, it starts a turn; if a run started in between, it waits until the run has no more
// tool calls (`steer` would cut into the run).

import { InProcessSession, type InProcessDeps } from "./inprocess.mjs";

export interface PiContext {
  cwd: string;
  isIdle?: () => boolean;
}

export interface PiInputEvent {
  text?: string;
}

export interface PiToolResultEvent {
  content?: { text?: string; type: string }[];
}

export interface PiCustomMessage {
  customType: string;
  content: string;
  display: boolean;
}

export interface PiSendOptions {
  triggerTurn?: boolean;
  deliverAs?: "steer" | "followUp" | "nextTurn";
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
      ctx?: PiContext,
    ) => { content: { text?: string; type: string }[] } | undefined,
  ): void;
  /** Absent in a host too old to send; the session is then never woken. */
  sendMessage?: (message: PiCustomMessage, options?: PiSendOptions) => void;
}

/** Register the mesh's pi handlers. */
export default function meshExtension(
  pi: PiApi,
  deps: InProcessDeps = {},
): void {
  const env = deps.env ?? process.env;
  if (env.GUARD_PARENT_SESSION !== undefined) return;
  const session = new InProcessSession("pi", deps);
  // The latest handler context, for `isIdle` when the watcher fires outside any handler.
  let context: PiContext | null = null;
  pi.on("session_start", (_event, ctx) => {
    context = ctx;
    session.start(ctx.cwd);
    const send = pi.sendMessage;
    if (send === undefined) return;
    session.armWake({
      deliver: (text) => {
        send.call(
          pi,
          { customType: "mesh-peer-input", content: text, display: true },
          { triggerTurn: true, deliverAs: "followUp" },
        );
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
    if (ctx !== undefined) context = ctx;
    const mail = session.receive("tool");
    return mail === ""
      ? undefined
      : { content: [...(event.content ?? []), { type: "text", text: mail }] };
  });
}
