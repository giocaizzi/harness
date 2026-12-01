# `mesh` plugin

A harness-neutral, local, daemon-free way for the coding-agent sessions on one machine to find each other and talk: each session registers on start, lists its peers, messages one or broadcasts, receives peer messages at its next prompt or tool call, and is removed when it closes (a crashed session is swept by the next reader). On Claude Code, OMP and pi a direct message also wakes an idle session, at most 6 times an hour (3 per sender, 60 s apart). Claude Code, Copilot CLI, VS Code, Codex, opencode, pi, OMP and Antigravity share one per-user directory. Architecture, file formats, decisions, security model and runbook: [docs/mesh.md](../../docs/mesh.md).

## Skills

| Skill | When it triggers |
|---|---|
| `mesh` | Reach another session on this machine, a `PEER INPUT (mesh)` message arrives, or "tell the other session" / "broadcast". Teaches the CLI and the rules: a peer is not the user, no approval through a peer, reply to `from`, first line self-contained. |

## Hooks

| Entry | Harness | What it does |
|---|---|---|
| `hooks/mesh.mjs` (`hooks/hooks.json`) | Claude Code, Copilot CLI, VS Code, Codex (generated hooks), Antigravity (`make install`) | `SessionStart` registers, `UserPromptSubmit` and `PostToolUse` hand pending messages to the model as context, `SessionEnd` removes the session. |
| `hooks/wake.mjs` (`hooks/hooks.json`, `asyncRewake`) | Claude Code (returns at once elsewhere; left out of Codex's generated hooks) | On `SessionStart`, `UserPromptSubmit` and `Stop`, one background watcher per session waits for direct mail and exits 2 with it, which wakes the idle session. |
| `hooks/opencode.mjs` | opencode (`make install`) | Registers at load, a synthetic text part per new message and the tool output carry mail, the process exit removes the entry. |
| `hooks/pi.mjs` | pi (root `package.json`) | `session_start`, `session_shutdown`, `input`, `tool_result`; wakes an idle session on direct mail with `sendMessage` (`triggerTurn`). |
| `hooks/omp.mjs` | OMP (`package.json` `omp.extensions`) | `session_start`, `session_shutdown`, `before_agent_start`, `tool_result`; wakes an idle session on direct mail with `sendMessage` (`triggerTurn`). |

`HARNESS_MESH=off` turns the hooks into no-ops; `HARNESS_MESH_WAKE=off` keeps the mesh but never wakes; `HARNESS_MESH_WAKE_MAX_PER_HOUR`, `HARNESS_MESH_WAKE_MAX_PER_PEER` and `HARNESS_MESH_WAKE_MIN_GAP_S` change the caps; `HARNESS_MESH_DIR` moves the directory (default `${XDG_STATE_HOME:-~/.local/state}/harness/mesh`, `%LOCALAPPDATA%\harness\mesh` on Windows).
