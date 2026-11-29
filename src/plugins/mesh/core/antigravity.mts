// The hooks `scripts/install.mjs` registers for Antigravity, which has no plugin hooks file of its own. Antigravity
// has no session start or end event, so the PreToolUse hook enrols a session at its first tool call (it never answers:
// an `allow` would pre-approve the tool call) and the Stop hook delivers mail as a `continue`; a session that closes is
// removed by the next reader's sweep (its process is gone).

import { join } from "node:path";

const MATCHER =
  "run_command|read_file|view_file|edit_file|write_file|invoke_subagent";

/** The `PreToolUse` and `Stop` hook groups for the plugin installed at `root`. */
export const antigravityHooks = (root: string): Record<string, unknown> => {
  const command = (event: string): unknown => ({
    type: "command",
    command: `node ${JSON.stringify(join(root, "hooks", "mesh.mjs"))} ${event} --harness=antigravity`,
  });
  return {
    PreToolUse: [{ matcher: MATCHER, hooks: [command("PreToolUse")] }],
    Stop: [command("Stop")],
  };
};
