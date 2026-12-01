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

import { InProcessSession, type InProcessDeps } from "./inprocess.mjs";

export interface OmpContext {
  agent?: { id?: string; kind?: string };
  cwd: string;
  isIdle?: () => boolean;
}

export interface OmpBeforeAgentStartEvent {
  prompt?: string;
  reason?: string;
}

export interface OmpCustomMessage {
  attribution: "agent";
  content: string;
  customType: string;
  display: boolean;
}

export interface OmpSendOptions {
  triggerTurn?: boolean;
  deliverAs?: "steer" | "followUp" | "nextTurn" | "aside";
}

export interface OmpApi {
  on(
    event: "session_start" | "session_shutdown",
    handler: (e: unknown, ctx: OmpContext) => void,
  ): void;
  on(
    event: "before_agent_start",
    handler: (
      e: OmpBeforeAgentStartEvent,
      ctx?: OmpContext,
    ) => { message: OmpCustomMessage } | undefined,
  ): void;
  on(
    event: "tool_result",
    handler: (
      e: unknown,
      ctx: OmpContext,
    ) => { additionalContext: string } | undefined,
  ): void;
  /** Absent in a host too old to send; the session is then never woken. */
  sendMessage?: (message: OmpCustomMessage, options?: OmpSendOptions) => void;
}

export interface OmpDeps extends InProcessDeps {
  now?: () => number;
}

const RETRY_WINDOW_MS = 5000;
const CUSTOM_TYPE = "mesh-peer-input";

const isChild = (ctx: OmpContext | undefined): boolean =>
  ctx?.agent?.kind === "sub";

const peerMessage = (content: string): OmpCustomMessage => ({
  customType: CUSTOM_TYPE,
  content,
  display: true,
  attribution: "agent",
});

/** Register the mesh's OMP handlers. */
export default function meshExtension(omp: OmpApi, deps: OmpDeps = {}): void {
  const session = new InProcessSession("omp", deps);
  const now = deps.now ?? Date.now;
  let last: { prompt: string; at: number; message: OmpCustomMessage } | null =
    null;
  // The latest handler context of the session, for `isIdle` when the watcher fires outside any handler.
  let context: OmpContext | null = null;
  const seen = (ctx: OmpContext | undefined): void => {
    if (ctx !== undefined && !isChild(ctx)) context = ctx;
  };
  omp.on("session_start", (_event, ctx) => {
    if (isChild(ctx)) return;
    seen(ctx);
    session.start(ctx.cwd);
    const send = omp.sendMessage;
    if (send === undefined) return;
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
    if (!isChild(ctx)) session.end();
  });
  omp.on("before_agent_start", (event, ctx) => {
    seen(ctx);
    if (event.reason === "revive") return undefined;
    const prompt = event.prompt ?? "";
    if (
      last !== null &&
      last.prompt === prompt &&
      now() - last.at < RETRY_WINDOW_MS
    ) {
      return { message: last.message };
    }
    const mail = session.receive("prompt");
    if (mail === "") return undefined;
    const message = peerMessage(mail);
    last = { prompt, at: now(), message };
    return { message };
  });
  omp.on("tool_result", (_event, ctx) => {
    if (isChild(ctx)) return undefined;
    seen(ctx);
    const mail = session.receive("tool");
    return mail === "" ? undefined : { additionalContext: mail };
  });
}
