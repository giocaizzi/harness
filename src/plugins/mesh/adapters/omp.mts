// OMP extension: joins the mesh on `session_start`, leaves on `session_shutdown`, hands peer mail to the model before
// each prompt (`before_agent_start` returns it as a message) and after each tool call (`tool_result` returns passive
// `additionalContext`). OMP loads the factory once per session and once per child, so a child (`ctx.agent.kind` is
// `sub`) never joins: it shares its parent's session.
//
// `before_agent_start` may run again for one prompt when the host retries its preparation, and a drain is not
// repeatable, so the message of a prompt is kept for a few seconds and returned again for the same prompt.

import { InProcessSession, type InProcessDeps } from "./inprocess.mjs";

export interface OmpContext {
  agent?: { id?: string; kind?: string };
  cwd: string;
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

export interface OmpApi {
  on(
    event: "session_start" | "session_shutdown",
    handler: (e: unknown, ctx: OmpContext) => void,
  ): void;
  on(
    event: "before_agent_start",
    handler: (
      e: OmpBeforeAgentStartEvent,
    ) => { message: OmpCustomMessage } | undefined,
  ): void;
  on(
    event: "tool_result",
    handler: (
      e: unknown,
      ctx: OmpContext,
    ) => { additionalContext: string } | undefined,
  ): void;
}

export interface OmpDeps extends InProcessDeps {
  now?: () => number;
}

const RETRY_WINDOW_MS = 5000;

const isChild = (ctx: OmpContext): boolean => ctx.agent?.kind === "sub";

/** Register the mesh's OMP handlers. */
export default function meshExtension(omp: OmpApi, deps: OmpDeps = {}): void {
  const session = new InProcessSession("omp", deps);
  const now = deps.now ?? Date.now;
  let last: { prompt: string; at: number; message: OmpCustomMessage } | null =
    null;
  omp.on("session_start", (_event, ctx) => {
    if (!isChild(ctx)) session.start(ctx.cwd);
  });
  omp.on("session_shutdown", (_event, ctx) => {
    if (!isChild(ctx)) session.end();
  });
  omp.on("before_agent_start", (event) => {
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
    const message: OmpCustomMessage = {
      customType: "mesh-peer-input",
      content: mail,
      display: true,
      attribution: "agent",
    };
    last = { prompt, at: now(), message };
    return { message };
  });
  omp.on("tool_result", (_event, ctx) => {
    if (isChild(ctx)) return undefined;
    const mail = session.receive("tool");
    return mail === "" ? undefined : { additionalContext: mail };
  });
}
