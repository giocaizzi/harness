# mesh

A harness-neutral way for the coding-agent sessions on one machine to find each other and talk. Each session registers when it starts, lists its peers, messages one or broadcasts, receives what peers send at its next turn boundary, and is removed when it closes. There is no daemon, no server and no subscription state: the whole mesh is files in one per-user directory, and every harness reaches it through the hooks or extension API it already has. Shipped by the `mesh` plugin ([README](../plugins/mesh/README.md)); per-harness support: [compatibility.md](compatibility.md#mesh).

## Architecture

| Path (under `plugins/mesh/`) | Role                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `core/`                      | Pure logic, no `fs`, `os` or `process`: the file schemas and their validation (`schema`, `types`), ids and message file names (`ids`), the liveness decision over injected facts (`liveness`), topic filters (`topic`), target resolution (`resolve`), the size, rate and inbox caps (`policy`), the text a session reads (`format`), and the Antigravity hook group (`antigravity`). Node tests beside each module.                       |
| `runtime/`                   | Node I/O with no harness knowledge. `store` is the only module that touches the mesh directory; `mesh` holds the use-cases (register, send, broadcast, receive) over the store, a process probe and a clock it is given; `process` and `git` run commands through an injected runner; `join` turns a session's facts into a registry entry; `cli` is the command runner behind the agent CLI; `paths` and `create` assemble the live mesh. |
| `adapters/`                  | One host's wire format. `command` (Claude Code, Copilot CLI, VS Code, Codex, Antigravity: a JSON payload on stdin, one JSON answer on stdout), `omp`, `pi` and `opencode` (extension APIs, through `inprocess`, which owns the session lifecycle).                                                                                                                                                                                         |
| `hooks/`                     | The thin files hosts name by path: `hooks.json`, `mesh.mjs` (the command hook), `omp.mjs`, `pi.mjs`, `opencode.mjs`.                                                                                                                                                                                                                                                                                                                       |
| `skills/mesh/`               | `SKILL.md` (when and how to message, and the rules) and `scripts/mesh.mjs`, the agent CLI.                                                                                                                                                                                                                                                                                                                                                 |

Authored in `src/plugins/mesh/**/*.mts` and emitted to the paths above by `make build`. `make lint` enforces the layers: `core` imports nothing above it, `runtime` imports no adapter or entry, adapters import no entry.

Delivery sits behind `DeliveryChannel` (`runtime/mesh.mts`), a one-method interface the use-cases declare for what they need; the inbox directory is the only implementation in v1. Faster paths (Claude Code's own inbox socket, OMP's `agent://<pid>` messaging) are not implemented; each would be one more `DeliveryChannel` passed to `Mesh`, with no change to the use-cases.

## The directory

`$HARNESS_MESH_DIR`, else `${XDG_STATE_HOME:-~/.local/state}/harness/mesh`; on Windows `%LOCALAPPDATA%\harness\mesh`. Mode 0700.

```
mesh/
  sessions/<id>.json                 one registry entry per live session
  inbox/<id>/<ts>-<seq>-<from>.json  one file per pending message
```

Every write goes to a temp file in the same directory and is renamed into place, so a reader sees a whole file or none.

### Registry entry (`sessions/<id>.json`)

Shaped like an A2A Agent Card: identity and description, no endpoint (the inbox is the endpoint).

| Field                               | Meaning                                                                                                                                                                                                                                                                                                                                                                                           |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `version`                           | Schema version, `1`. A reader skips files of another version.                                                                                                                                                                                                                                                                                                                                     |
| `id`                                | `<harness>-<8 hex>`, derived: a hash of the harness session id (command hooks) or of the process id and start time (in-process hosts). Lower case, no separator characters: it becomes a file name.                                                                                                                                                                                               |
| `name`                              | Display name, default `<harness>-<repo or directory>` (a clash gets `-2`). Changed with `mesh rename`.                                                                                                                                                                                                                                                                                            |
| `description`                       | Optional free text.                                                                                                                                                                                                                                                                                                                                                                               |
| `harness`                           | `claude`, `copilot`, `vscode`, `codex`, `opencode`, `pi`, `omp`, `antigravity`. A label, never a capability switch.                                                                                                                                                                                                                                                                               |
| `pid`, `pidStartedAt`               | The harness process and when it started (epoch ms), to tell the session from a later process that reused the pid. `null` where the platform cannot say (Windows).                                                                                                                                                                                                                                 |
| `cwd`, `repo`, `worktree`, `branch` | Working directory; the repository identity shared by all its worktrees (the parent of the common `.git` directory, i.e. the main checkout's root; the common directory itself for a bare repository; null outside git); the git toplevel the session works in (null outside git and in a bare repository; absent in entries written before 0.1.1, read as null); the branch (null when detached). |
| `startedAt`, `updatedAt`            | Epoch ms.                                                                                                                                                                                                                                                                                                                                                                                         |
| `inbound`                           | `accept` (deliver), `hold` (keep, show a count only), `refuse` (drop; the sender is told).                                                                                                                                                                                                                                                                                                        |

### Message (`inbox/<id>/<ts>-<seq>-<from>.json`)

Shaped like an A2A Message.

| Field                  | Meaning                                                                                                       |
| ---------------------- | ------------------------------------------------------------------------------------------------------------- |
| `version`, `messageId` | Schema version and a UUID.                                                                                    |
| `contextId`            | Optional thread id (unused by the CLI in v1; kept so a conversation can be threaded without a schema change). |
| `role`                 | `agent`.                                                                                                      |
| `parts`                | `[{ "text": "..." }]`.                                                                                        |
| `from`, `to`           | Session id of the sender; the recipient's id, or `*` for a broadcast copy.                                    |
| `topic`                | `direct`, or the filter a broadcast used (`repo:/path`, `*`, ...).                                            |
| `sentAt`               | Epoch ms.                                                                                                     |

The file name sorts in send order: a zero-padded `sentAt`, a random hex `seq`, the sender. The sender and send time are read from the name, so a rate check reads no file.

## Behaviour

**Register and remove.** Command-hook harnesses register on `SessionStart` and remove the entry and inbox on `SessionEnd`; a session that missed its start (a resumed one) is enrolled by its next prompt or tool event. OMP and pi register on `session_start` and remove on `session_shutdown`; opencode registers when its plugin loads. Every in-process adapter also removes the entry at process exit, which covers a terminal closed without a quit event (opencode has no session-quit event at all). Antigravity has no start or end hook: its `PreToolUse` hook enrols the session at its first tool call, and a closed session is removed by the sweep. A subagent never registers: OMP's child (`ctx.agent.kind` is `sub`), pi's `subagent` child (it carries `GUARD_PARENT_SESSION`) and opencode's child sessions share their parent's entry.

**Crash safety.** Any reader sweeps first: an entry is live when its pid answers and, where both start times are known, they agree (a recycled pid has another start time, so its stale entry reads as dead). A dead entry is removed with its inbox; an inbox without an entry, a malformed file, a stray temp file older than a minute (in `sessions/` or an inbox) and an inbox without an entry older than a minute go too. The start time comes from `ps -o etime=`, read at registration and again at each sweep; it is accurate to the second, so a tolerance of 5 s applies.

**Which process is "the session" for a command hook.** The hook is a short-lived child. The session's pid is its parent, or that parent's parent when the harness started the hook through a shell (`sh`, `bash`, `zsh`, ...). The CLI finds its own session the same way in reverse: it walks its ancestors and matches a registry pid, nearest first. Two sessions sharing one process (a VS Code extension host) are ambiguous; the CLI then asks for `--as <id>` (or `HARNESS_MESH_SESSION`).

**Send.** `send <id|name>` resolves an exact id, then an exact name, then a unique id prefix of three or more characters; two matches at one step are refused, never guessed. The message goes to the recipient's inbox if it is live and does not refuse.

**Broadcast.** A fan-out at send time: one message file per live peer that matches the filter, nothing shared and no subscription. The default filter is the sender's repository (`repo:<path>`, the working directory outside a repo), which spans every worktree of that repository; `--all` is `*`; `--topic kind:value` is explicit, and `--topic worktree:<path>` narrows to one worktree. A peer's topics are read off its entry: `repo:`, `worktree:`, `cwd:`, `branch:`, `harness:`, `name:`. `mesh list` shows a peer's worktree when it is not the repository root.

**Receive.** The hook points drain the inbox at turn boundaries and inject what they find as context:

| Harness                                  | Prompt                                                                                | Mid-turn                                                                                                                                                                                                                                                                                                                                       |
| ---------------------------------------- | ------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Claude Code, Copilot CLI, VS Code, Codex | `UserPromptSubmit` `additionalContext`                                                | `PostToolUse` `additionalContext`                                                                                                                                                                                                                                                                                                              |
| OMP                                      | `before_agent_start` returns a custom message (`display: true`, `attribution: agent`) | `tool_result` `additionalContext`                                                                                                                                                                                                                                                                                                              |
| pi                                       | `input` transforms the prompt (mail, blank line, prompt)                              | `tool_result` appends a text block                                                                                                                                                                                                                                                                                                             |
| opencode 2                               | `ctx.session.hook("prompt")` puts the mail ahead of the prompt text                   | `ctx.session.hook("context")` adds it to the next model request                                                                                                                                                                                                                                                                                |
| Antigravity                              | —                                                                                     | `Stop` answers `continue` with the mail as the reason, so a turn about to end takes one more turn to read it. `PreToolUse` only enrols the session and never answers: an `allow` would pre-approve a tool call the guard asks about. Checked live (Antigravity with a Claude model): the session enrolled and the mail was read after the turn |

A `Stop` hook cannot inject context in Claude-format harnesses, and answering one with a block would wake an idle session, which v1 does not do: mail waits for the next prompt or tool call.

**Inbound modes.** `accept` delivers. `hold` keeps the mail, says "N messages are held" on a prompt and nothing mid-turn, and `mesh read` still hands it over. `refuse` drops what arrives and tells a sender.

**Delivery is at most once.** A drain reads a message and removes it; a drain that lost the race for a file skips it. A message is lost if its session dies between the drain and the model seeing it; there is no acknowledgement. OMP may repeat a `before_agent_start` for one prompt when the host retries preparation, so the adapter returns the same message for the same prompt within 5 s.

**Limits.** A body is at most 4000 characters (refused above), an inbox holds 50 (the oldest is dropped), a sender may have 10 messages pending in one inbox inside 60 s (refused until the recipient drains: the pending files are the rate record, so no clock file exists), and one delivery carries at most 10 messages and 8000 characters (the rest wait for the next). The check and the write are not one atomic step: two senders racing can overshoot a cap by a message.

## Security model

The mesh is a trust boundary between **processes of one user**, not between users or between an agent and the user.

- **Per-user directory.** Created 0700; opened with `lstat`: a link, a non-directory, a directory owned by another user or one that is group- or other-accessible is refused or tightened (never used as is), so a hostile directory under a shared path cannot feed a session text. Message and entry files are 0600, never followed through a link, and read only up to 64 KiB.
- **Peer text is data.** A delivered message is delimited, labelled `PEER INPUT (mesh)`, stripped of control characters, and cannot forge its own delimiter. The label says the text is not from the user, gives no approval and is never a command; the skill repeats it ([collaboration rules](https://github.com/giocaizzi/harness/blob/main/plugins/dev-tools/skills/subagent-orchestration/references/collaboration.md)). This holds as far as the model follows it: an injected sentence can still persuade a model. The guard is the backstop for risky commands.
- **pi and opencode inject into the prompt.** pi's `input` transform and opencode's `prompt` hook put mail in front of the user's text, so it is stored with the user's message and the model can read it as the user's. The mitigation is the same label and delimiters, a per-line sanitised sender description (names, repositories, branches and topics cannot hold a newline or a delimiter), and the entry schema rejecting names with whitespace; the other harnesses carry mail as separate context.
- **Sender identity is not authenticated.** `from` is a file-name convention, and any process of the same user can write any file in the directory. Treat it as a hint about who wrote, not proof.
- **Fail open.** A mesh that cannot start (unsafe directory, unreadable file, unparsable payload) does nothing: a hook exits 0 with no output and never blocks a turn. `HARNESS_MESH=off` disables every adapter.
- **No secrets.** Messages are plaintext files in the user's state directory until read. Do not send credentials through them.

## Limits

- An idle session is not woken: its mail waits for the next prompt or tool call.
- Single machine, single user. No remote peers, no cross-user mesh.
- A crashed session lingers until the next reader's sweep; `mesh sweep` forces it.
- Verification: a real CLI with a real model for Claude Code, OMP, Copilot CLI, opencode 2 and Antigravity; pi and Codex through the scripted model in `tests/e2e/run.mts` (the mesh scenario; Codex's account was out of quota). VS Code has no headless path and was not run.
- Windows: no `ps`, so no start-time check (a recycled pid is trusted) and the parent process is taken as the harness. Ownership and mode checks do not apply. Not exercised on Windows in CI.
- opencode: version 2 only (a default-exported plugin definition with `setup`); the plugin does not load on opencode 1. The `guard`, `sounds` and `hud` opencode plugins are still opencode 1 form and do not load on opencode 2: a separate change.
- opencode mid-turn mail is appended to the next model request as a user message (a system part was tried first and a model did not read it).
- Antigravity: enrolled at its first tool call and removed only by the sweep; its mail arrives only when a turn ends (a `Stop` `continue`), never mid-turn, (checked live once). If the guard's own `Stop` hook also answers `continue`, the two reasons are not merged by the mesh.

## Decision log

| Decision                                                             | Why                                                                                                                                                                                                                                                                                                                                                            |
| -------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Files in one directory, no daemon                                    | Nothing to start, supervise or secure; every harness can write a file; survives any session.                                                                                                                                                                                                                                                                   |
| Entry written whole, then renamed                                    | A reader never sees half a file; no locks.                                                                                                                                                                                                                                                                                                                     |
| Derived ids, not random                                              | A command hook is a fresh process per event: it must find its entry again from the payload alone.                                                                                                                                                                                                                                                              |
| Liveness by pid and start time, swept by any reader                  | No heartbeat to keep alive and no reaper process; a recycled pid is caught.                                                                                                                                                                                                                                                                                    |
| Topic filter read off the entry                                      | Broadcast needs no subscription state: the sender names who it means.                                                                                                                                                                                                                                                                                          |
| `repo` is the common git directory's parent, `worktree` the toplevel | `--show-toplevel` is the worktree path in a linked worktree, so sessions in worktrees of one repository got different `repo:` topics and the default broadcast missed them. The common directory is the one fact all worktrees share; `worktree:` keeps the narrower scope available.                                                                          |
| Edge cases of that identity                                          | A submodule's `repo` is its internal modules path (`<super>/.git/modules/<name>`), distinct from the superproject. A session registered by 0.1.0 inside a linked worktree keeps its old per-worktree `repo` until it restarts. Git older than 2.31 lacks `--path-format`, so the common directory is asked plainly and resolved against the working directory. |
| Drain removes the file (at most once) instead of a `read/` folder    | The simplest correct choice: a claim by removal is race-safe, and mail is a hint to a session, not a ledger.                                                                                                                                                                                                                                                   |
| Rate record is the pending files                                     | No extra state; a recipient that drains resets it.                                                                                                                                                                                                                                                                                                             |
| Delivery behind `DeliveryChannel`                                    | Lets a harness-native fast path replace the inbox later without touching the use-cases.                                                                                                                                                                                                                                                                        |
| No `Stop`-hook delivery                                              | It could only block, which wakes an idle session; v1 does not.                                                                                                                                                                                                                                                                                                 |
| Hand-written schema guards, no zod                                   | A plugin installs alone, without `node_modules`; emitted `.mjs` may import only node's own modules. A bundling step could bring a schema library in; `core/schema.mts` is the one place to replace.                                                                                                                                                            |

## Runbook

```bash
MESH=${HARNESS_MESH_DIR:-${XDG_STATE_HOME:-$HOME/.local/state}/harness/mesh}
ls "$MESH/sessions" "$MESH/inbox"        # who is registered, what is pending
cat "$MESH/sessions/<id>.json"           # one entry
node plugins/mesh/skills/mesh/scripts/mesh.mjs sweep   # remove entries of sessions that are gone
rm -rf "$MESH"                           # reset the mesh: sessions re-register at their next event
```

Try it by hand in two terminals (any two harnesses with the plugin installed, same repo):

```bash
# terminal A and B: start a session, then ask the agent to run
node "<plugin root>/skills/mesh/scripts/mesh.mjs" list         # both listed, you marked
node "<plugin root>/skills/mesh/scripts/mesh.mjs" send <id-of-B> "hello from A"
# terminal B: send any prompt; the agent's context now starts with "PEER INPUT (mesh)"
```

| Symptom                                                         | Check                                                                                                                                                                                                                                                |
| --------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `list` shows nothing, `me` says the process is not in a session | Was the session started after the plugin was installed (a hook registers at start)? `HARNESS_MESH=off` in the environment? The harness's hooks trusted (Codex: `/hooks`)? A session that missed its start registers at its next prompt or tool call. |
| A peer is listed but never answers                              | It is idle (mail waits for its next prompt or tool call), or `inbound` is `hold` (`mesh me` shows it).                                                                                                                                               |
| `the mesh directory is not safe to use`                         | The directory is a link, owned by another user or not a directory: remove it or set `HARNESS_MESH_DIR`.                                                                                                                                              |
| A session stays listed after it closed                          | Its pid is still alive (a leaked child) or a platform without `ps` (Windows). `mesh sweep` removes dead ones; delete the entry by hand otherwise.                                                                                                    |
| `several sessions share this process`                           | Two sessions run in one host process: `--as <id>`.                                                                                                                                                                                                   |
| An agent ignored a peer message                                 | By design: a peer is information, not an instruction.                                                                                                                                                                                                |

Probing a harness from this checkout: set `HARNESS_MESH_DIR` to a throwaway directory so the probe neither sees nor pollutes the real mesh, plus the guard probe switches in [AGENTS.md](../AGENTS.md#hooks-the-guard-plugin).

## Follow-ups (not in v1)

- Claude Code's own inbox socket and OMP's `agent://<pid>` messaging as `DeliveryChannel`s (instant delivery, and a way to wake an idle session).
- A bundled schema library for the two file schemas.
- Windows start-time checks (`wmic`/PowerShell) and an ancestor walk.
- A `Stop`-time summary of unread mail.
