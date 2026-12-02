// The hooks `scripts/install.mjs` registers for Antigravity, which has no plugin hooks file of its own. Its
// `SessionStart` hook enrols a new session, the PreToolUse hook enrols one that started before the install (it never
// answers: an `allow` would pre-approve the tool call), and the Stop hook delivers mail as a `continue`. Antigravity
// has no session end event: a session that closes is removed by the next reader's sweep (its process is gone).

import { join } from "node:path";

const MATCHER =
  "run_command|read_file|view_file|edit_file|write_file|invoke_subagent";

/**
 * Consecutive `continue` answers one run may take from the mesh: a Stop whose input says it is already a continuation
 * (`continuationActive`) at `executionNum` this or higher stops, leaving the mail for the next turn. Peer mail could
 * otherwise keep a session running turn after turn, bounded only by the senders' rate limit.
 */
export const MAX_STOP_CONTINUES = 3;

/** Whether an Antigravity `Stop` input has used up its continues (`MAX_STOP_CONTINUES`). */
export const stopCapped = (payload: Record<string, unknown>): boolean =>
  payload.continuationActive === true &&
  typeof payload.executionNum === "number" &&
  payload.executionNum >= MAX_STOP_CONTINUES;

/** The `SessionStart`, `PreToolUse` and `Stop` hook groups for the plugin installed at `root`. */
export const antigravityHooks = (root: string): Record<string, unknown> => {
  const command = (event: string): unknown => ({
    type: "command",
    command: `node ${JSON.stringify(join(root, "hooks", "mesh.mjs"))} ${event} --harness=antigravity`,
  });
  return {
    SessionStart: [command("SessionStart")],
    PreToolUse: [{ matcher: MATCHER, hooks: [command("PreToolUse")] }],
    Stop: [command("Stop")],
  };
};
