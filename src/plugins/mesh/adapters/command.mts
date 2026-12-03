// The command-hook wire format of Claude Code, Copilot CLI, VS Code Copilot, Codex and Antigravity: a JSON payload on
// stdin, one JSON answer on stdout. The hook is a fresh process per event, so the session is found again by an id
// derived from the payload's session id, and its pid is the harness process above the hook.
//
// Two jobs, kept apart: `route` turns the call into a mesh action and the mail it yields, and `render` writes the
// harness's answer. A hook must never break a turn, so the entry wraps both: any failure is silence.

import { stopCapped } from "../core/antigravity.mjs";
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
  | "Stop"
  | "SessionEnd";

const EVENTS: Record<string, Event> = {
  sessionstart: "SessionStart",
  userpromptsubmit: "UserPromptSubmit",
  userpromptsubmitted: "UserPromptSubmit",
  posttooluse: "PostToolUse",
  pretooluse: "PreToolUse",
  stop: "Stop",
  sessionend: "SessionEnd",
};

const text = (value: unknown): string | undefined =>
  typeof value === "string" && value.length > 0 ? value : undefined;

/** The canonical event for a hook name (`sessionStart` and `SessionStart` alike), or null for one the mesh ignores. */
export const eventOf = (name: string | undefined): Event | null =>
  name === undefined ? null : (EVENTS[name.toLowerCase()] ?? null);

const HARNESSES = new Set([
  "claude",
  "copilot",
  "vscode",
  "codex",
  "antigravity",
]);

/** The harness the hook runs for: `--harness=`, else what the plugin environment says (the guard's convention). */
export function harnessOf(
  argv: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
): string {
  const flag = argv
    .find((arg) => arg.startsWith("--harness="))
    ?.slice("--harness=".length)
    .toLowerCase();
  if (flag !== undefined && HARNESSES.has(flag)) return flag;
  // Copilot CLI sets the Claude variables too (it runs Claude-format plugins), so its own come first.
  if (env.COPILOT_PLUGIN_DATA !== undefined) return "copilot";
  if (env.CLAUDE_PLUGIN_DATA !== undefined) return "claude";
  if (env.CLAUDE_PLUGIN_ROOT !== undefined) return "vscode";
  return "claude";
}

/**
 * Claude Code, VS Code and Codex read `hookSpecificOutput` (Codex fails the hook on a field it does not know, so it
 * gets nothing else); Copilot CLI reads the top level.
 */
const contextAnswer = (
  harness: string,
  event: Event,
  context: string,
): string =>
  JSON.stringify(
    harness === "copilot"
      ? { additionalContext: context }
      : {
          hookSpecificOutput: {
            hookEventName: event,
            additionalContext: context,
          },
        },
  );

/**
 * Antigravity's hook protocol answers a PreToolUse with a decision, and an `allow` would pre-approve a tool call the
 * guard asks about, so the mesh never answers one: its PreToolUse hook only enrols the session and stays silent.
 * Mail is delivered where a decision carries no approval: the `Stop` hook answers `continue` with the mail as the
 * reason, so a turn that is about to end with mail waiting takes one more turn to read it.
 */
const antigravityAnswer = (event: Event, context: string): string =>
  event === "Stop" && context !== ""
    ? JSON.stringify({ decision: "continue", reason: context })
    : "";

/** The stdout text for `mail` ("" for nothing to say). */
function render(harness: string, event: Event, mail: string): string {
  if (harness === "antigravity") return antigravityAnswer(event, mail);
  return mail === "" ? "" : contextAnswer(harness, event, mail);
}

/** The session a hook call speaks for: its id, the harness pid above the hook, and a way to enrol it. */
export interface HookSession {
  id: string;
  pid: number;
  enrol: () => void;
}

/** Find the session of a hook call again from its payload (a harness session id, else the harness process). */
export function sessionOf(
  host: CommandHost,
  harness: string,
  payload: Record<string, unknown>,
): HookSession {
  const pid = harnessPid(host.parentPid, host.run, host.platform);
  const key =
    text(payload.session_id) ??
    text(payload.sessionId) ??
    text(payload.conversationId) ??
    `pid:${String(pid)}`;
  return {
    id: deriveSessionId(harness, key),
    pid,
    enrol: () => {
      joinMesh(host, {
        harness,
        key,
        pid,
        cwd: text(payload.cwd) ?? host.cwd,
      });
    },
  };
}

/**
 * Do what the event asks of the mesh; the mail it yields, "" for none. A start enrols the session and a end removes
 * it; any other event first enrols a session that missed its start (a resumed one, or an Antigravity session that
 * began before the install), then drains: a prompt may show a held count, a tool boundary stays quiet about it.
 */
function route(
  host: CommandHost,
  harness: string,
  event: Event,
  payload: Record<string, unknown>,
): string {
  const { id, enrol } = sessionOf(host, harness, payload);
  switch (event) {
    case "SessionEnd":
      host.mesh.deregister(id);
      return "";
    case "SessionStart":
      enrol();
      return "";
    case "PreToolUse":
      // Enrol a session that missed its start, and for Antigravity say nothing: see `antigravityAnswer`.
      if (!host.mesh.hasSession(id)) enrol();
      return harness === "antigravity"
        ? ""
        : host.mesh.receive(id, "tool").text;
    case "UserPromptSubmit":
    case "PostToolUse":
    case "Stop":
      if (!host.mesh.hasSession(id)) enrol();
      return host.mesh.receive(
        id,
        event === "UserPromptSubmit" ? "prompt" : "tool",
      ).text;
  }
}

/**
 * Handle one hook call and return the stdout text. `eventName` is the hook's argv name; the payload's
 * `hook_event_name` stands in for it.
 */
export function handleCommand(
  host: CommandHost,
  harness: string,
  eventName: string | undefined,
  raw: unknown,
): string {
  const payload = isRecord(raw) ? raw : {};
  const event = eventOf(eventName ?? text(payload.hook_event_name));
  // Only Antigravity delivers on a Stop: elsewhere a Stop hook cannot add context without blocking the end of a turn.
  // A capped Antigravity Stop drains nothing, so the mail waits for a later turn.
  if (
    event === null ||
    (event === "Stop" && (harness !== "antigravity" || stopCapped(payload)))
  )
    return "";
  return render(harness, event, route(host, harness, event, payload));
}
