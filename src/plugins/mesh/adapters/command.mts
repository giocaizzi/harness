// The command-hook wire format of Claude Code, Copilot CLI, VS Code Copilot, Codex and Antigravity: a JSON payload on
// stdin, one JSON answer on stdout. The hook is a fresh process per event, so the session is found again by an id
// derived from the payload's session id, and its pid is the harness process above the hook.
//
// Two jobs, kept apart: `route` turns the call into a mesh action and the mail it yields, and `render` writes the
// harness's answer. A hook must never break a turn, so the entry wraps both: any failure is silence.

import { deriveSessionId } from "../core/ids.mjs";
import { isRecord } from "../core/schema.mjs";
import type { MeshHost } from "../runtime/create.mjs";
import { joinMesh } from "../runtime/join.mjs";
import { harnessPid } from "../runtime/process.mjs";

export interface CommandHost extends MeshHost {
  /** The hook process's parent. */
  parentPid: number;
  platform: NodeJS.Platform;
  /** Where the hook runs when the payload names no directory. */
  cwd: string;
}

export type Event =
  | "SessionStart"
  | "UserPromptSubmit"
  | "PostToolUse"
  | "PreToolUse"
  | "SessionEnd";

const EVENTS: Record<string, Event> = {
  sessionstart: "SessionStart",
  userpromptsubmit: "UserPromptSubmit",
  userpromptsubmitted: "UserPromptSubmit",
  posttooluse: "PostToolUse",
  pretooluse: "PreToolUse",
  sessionend: "SessionEnd",
};

const text = (value: unknown): string | undefined =>
  typeof value === "string" && value.length > 0 ? value : undefined;

/** The canonical event for a hook name (`sessionStart` and `SessionStart` alike), or null for one the mesh ignores. */
export const eventOf = (name: string | undefined): Event | null =>
  name === undefined ? null : (EVENTS[name.toLowerCase()] ?? null);

/** Claude and VS Code read `hookSpecificOutput`; Copilot CLI reads the top level. */
const contextAnswer = (event: Event, context: string): string =>
  JSON.stringify({
    hookSpecificOutput: { hookEventName: event, additionalContext: context },
    additionalContext: context,
  });

/**
 * Antigravity answers a PreToolUse with a decision; the mail rides in `reason` of an `allow`, the only free text
 * its hook protocol has. It always answers.
 */
const antigravityAnswer = (context: string): string =>
  JSON.stringify(
    context === ""
      ? { decision: "allow" }
      : { decision: "allow", reason: context },
  );

/** The stdout text for `mail` ("" for nothing to say). */
function render(harness: string, event: Event, mail: string): string {
  if (harness === "antigravity") return antigravityAnswer(mail);
  return mail === "" ? "" : contextAnswer(event, mail);
}

/**
 * Do what the event asks of the mesh; the mail it yields, "" for none. A start enrols the session and a end removes
 * it; any other event first enrols a session that missed its start (a resumed one, or Antigravity, which has no start
 * hook), then drains: a prompt may show a held count, a tool boundary stays quiet about it.
 */
function route(
  host: CommandHost,
  harness: string,
  event: Event,
  payload: Record<string, unknown>,
): string {
  const pid = harnessPid(host.parentPid, host.run, host.platform);
  const key =
    text(payload.session_id) ??
    text(payload.sessionId) ??
    text(payload.conversationId) ??
    `pid:${String(pid)}`;
  const id = deriveSessionId(harness, key);
  const enrol = (): void => {
    joinMesh(host, { harness, key, pid, cwd: text(payload.cwd) ?? host.cwd });
  };
  switch (event) {
    case "SessionEnd":
      host.mesh.deregister(id);
      return "";
    case "SessionStart":
      enrol();
      return "";
    case "UserPromptSubmit":
    case "PostToolUse":
    case "PreToolUse":
      if (!host.mesh.hasSession(id)) enrol();
      return host.mesh.receive(
        id,
        event === "UserPromptSubmit" ? "prompt" : "tool",
      ).text;
  }
}

/**
 * Handle one hook call and return the stdout text. `eventName` is the hook's argv name; the payload's
 * `hook_event_name` stands in for it. Antigravity has one hook, a PreToolUse, whatever the name.
 */
export function handleCommand(
  host: CommandHost,
  harness: string,
  eventName: string | undefined,
  raw: unknown,
): string {
  const payload = isRecord(raw) ? raw : {};
  const event =
    harness === "antigravity"
      ? "PreToolUse"
      : eventOf(eventName ?? text(payload.hook_event_name));
  if (event === null) return "";
  return render(harness, event, route(host, harness, event, payload));
}
