# mesh

A harness-neutral way for the coding-agent sessions on one machine to find each other and talk. Each session registers when it starts, lists its peers, messages one or broadcasts, receives what peers send at its next turn boundary, and is removed when it closes; on Claude Code, OMP and pi a direct message also wakes an idle session ([Wake](#wake)). There is no daemon, no server and no subscription state: the whole mesh is files in one per-user directory, and every harness reaches it through the hooks or extension API it already has. Shipped by the `mesh` plugin ([README](../plugins/mesh/README.md)); per-harness support: [compatibility.md](compatibility.md#mesh).

## Architecture

| Path (under `plugins/mesh/`) | Role                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `core/`                      | Pure logic, no `fs`, `os` or `process`: the file schemas and their validation (`schema`, `types`), ids and message file names (`ids`), the liveness decision over injected facts (`liveness`), topic filters (`topic`), target resolution (`resolve`), the size, rate and inbox caps (`policy`), the wake decision and its caps (`wake`), the text a session reads (`format`), and the Antigravity hook group (`antigravity`). Node tests beside each module. |
| `runtime/`                   | Node I/O with no harness knowledge. `store` is the only module that touches the mesh directory; `mesh` holds the use-cases (register, send, broadcast, receive, wake) over the store, a process probe and a clock it is given; `waker` watches one inbox and wakes its session; `process` and `git` run commands through an injected runner; `join` turns a session's facts into a registry entry; `cli` is the command runner behind the agent CLI; `stdin` reads a hook's payload; `paths` and `create` assemble the live mesh. |
| `adapters/`                  | One host's wire format. `command` (Claude Code, Copilot CLI, VS Code, Codex, Antigravity: a JSON payload on stdin, one JSON answer on stdout), `claude-wake` (Claude Code's `asyncRewake` watcher), `omp`, `pi` and `opencode` (extension APIs, through `inprocess`, which owns the session lifecycle and the in-process wake). |
| `hooks/`                     | The thin files hosts name by path: `hooks.json`, `mesh.mjs` (the command hook), `wake.mjs` (Claude Code's wake hook), `omp.mjs`, `pi.mjs`, `opencode.mjs`. |
| `skills/mesh/`               | `SKILL.md` (when and how to message, and the rules) and `scripts/mesh.mjs`, the agent CLI.                                                                                                                                                                                                                                                                                                                                                 |

Authored in `src/plugins/mesh/**/*.mts` and emitted to the paths above by `make build`. `make lint` enforces the layers: `core` imports nothing above it, `runtime` imports no adapter or entry, adapters import no entry.

Delivery sits behind `DeliveryChannel` (`runtime/mesh.mts`), a one-method interface the use-cases declare for what they need; the inbox directory is the only implementation. Faster paths (Claude Code's own inbox socket, OMP's `agent://<pid>` messaging) are not implemented; each would be one more `DeliveryChannel` passed to `Mesh`, with no change to the use-cases. Waking does not need one: each harness's own plugin watches its own inbox ([Wake](#wake)).

## The directory

`$HARNESS_MESH_DIR`, else `${XDG_STATE_HOME:-~/.local/state}/harness/mesh`; on Windows `%LOCALAPPDATA%\harness\mesh`. Mode 0700.

```
mesh/
  sessions/<id>.json                 one registry entry per live session
  inbox/<id>/<ts>-<seq>-<from>.json  one file per pending message
  wake/<id>.json                     the session's wakes of the last hour and its caps
  wake/<id>.lock                     Claude Code: the session's one watcher process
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

### Wake state (`wake/<id>.json`) and lock (`wake/<id>.lock`)

| File             | Fields |
| ---------------- | ------ |
| `wake/<id>.json` | `version` `1`; `caps` (`maxPerHour`, `maxPerPeer`, `minGapMs`: the caps of the session's watcher, so a sender reads them too); `wakes`, a list of `{ at, from }`, the time of a wake and the senders whose direct mail caused it, pruned to the last hour on each write and read up to 1000 records. |
| `wake/<id>.lock` | `version` `1`, `pid`, `pidStartedAt`: the watcher process that holds the session (Claude Code only). Written whole and linked into place, so taking it is atomic. |

Both are validated by hand in `core/schema.mts`, written 0600 through a temp file, read only as regular files up to 64 KiB, and go with the session (`SessionEnd`, a sweep). A missing or malformed state file counts as no wakes; a malformed lock, or one whose holder is dead (pid gone, or a recycled pid with another start time), is stale and replaced.

## Behaviour

**Register and remove.** Command-hook harnesses register on `SessionStart` and remove the entry and inbox on `SessionEnd`; a session that missed its start (a resumed one) is enrolled by its next prompt or tool event. OMP and pi register on `session_start` and remove on `session_shutdown`; opencode registers when its plugin loads. Every in-process adapter also removes the entry at process exit, which covers a terminal closed without a quit event (opencode has no session-quit event at all). Antigravity registers on `SessionStart`, and its `PreToolUse` hook enrols a session that began before the install at its first tool call; it has no end hook, so a closed session is removed by the sweep. A subagent never registers: OMP's child (`ctx.agent.kind` is `sub`), pi's `subagent` child (it carries `GUARD_PARENT_SESSION`) and opencode's child sessions share their parent's entry.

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
| Antigravity                              | —                                                                                     | `Stop` answers `continue` with the mail as the reason, so a turn about to end takes one more turn to read it; at most 3 continues in a row (a `Stop` with `continuationActive` at `executionNum` 3 or more lets the turn end and leaves the mail for a later one), so peer mail cannot keep a session running. `PreToolUse` only enrols the session and never answers: an `allow` would pre-approve a tool call the guard asks about. Checked live (Antigravity with a Claude model): the session enrolled and the mail was read after the turn |

A `Stop` hook cannot inject context in Claude-format harnesses, and answering one with a block would wake the session with no way to say why. Claude Code is woken another way ([Wake](#wake)); on the others mail waits for the next prompt or tool call.

**Inbound modes.** `accept` delivers. `hold` keeps the mail, says "N messages are held" on a prompt and nothing mid-turn, and `mesh read` still hands it over. `refuse` drops what arrives and tells a sender.

**Delivery is at most once.** A drain reads a message and removes it; a drain that lost the race for a file skips it. A message is lost if its session dies between the drain and the model seeing it; there is no acknowledgement. OMP may repeat a `before_agent_start` for one prompt when the host retries preparation, so the adapter returns the same message for the same prompt within 5 s.

**Limits.** A body is at most 4000 characters (refused above), an inbox holds 50 (the oldest is dropped), a sender may have 10 messages pending in one inbox inside 60 s (refused until the recipient drains: the pending files are the rate record, so no clock file exists), and one delivery carries at most 10 messages and 8000 characters (the rest wait for the next). The check and the write are not one atomic step: two senders racing can overshoot a cap by a message.

## Wake

An idle session (waiting for its user) is woken when **direct** mail reaches its own inbox: its own plugin watches `inbox/<its id>/` and starts a turn in its own conversation, through the harness's documented API. A wake never opens or targets another session, never starts a process of another conversation, and adds no authority: the turn carries the same labelled `PEER INPUT (mesh)` block as any delivery, after one line that says peer mail arrived, is not from the user and implies no user request, and that the session may answer a question with `mesh send` but starts no other work, runs no other command and changes no file because of it. The line claims no turn state, because Claude Code's watcher cannot tell an idle session from a busy one: mail that lands mid-turn there still ends the watcher, reaches the model as a reminder and counts as a wake.

| Harness | Wake | How |
| ------- | ---- | --- |
| Claude Code | yes (checked live) | A command hook with `asyncRewake: true` on `SessionStart`, `UserPromptSubmit` and `Stop` (`hooks/wake.mjs`). Claude runs it in the background; it takes the session's lock (`wake/<id>.lock`), watches the inbox, and on direct mail drains it, prints it on stderr and exits 2, which wakes Claude even when idle and shows the text as a system reminder. A second firing while a watcher runs exits 0 at once. Claude enforces the hook `timeout` (86400 s): the watcher leaves on its own a minute before it, on a signal, and when the session's entry or process is gone, releasing the lock each time; the next `UserPromptSubmit` or `Stop` arms a new one. Claude Code's private inbox socket and channels are not used. |
| OMP | yes (checked live) | In the extension's process (`adapters/omp.mts`): on direct mail, when `ctx.isIdle()`, `pi.sendMessage` a custom message (`customType: mesh-peer-input`, `attribution: agent`, `display: true`) with `triggerTurn: true` and `deliverAs: "followUp"`. A busy session is not woken: its mail arrives mid-turn at the next `tool_result` as before, and the watcher looks again within 5 s. `followUp` never interrupts a running tool batch; `aside` was not taken because it ends a running interruptible `wait`, `steer` because it cuts into the run. |
| pi | yes (checked live, scripted model) | The same in pi's extension (`adapters/pi.mts`): `pi.sendMessage` a custom message with `triggerTurn: true`, `deliverAs: "followUp"` (queued until the run has no more tool calls, if one started in between). `sendUserMessage` was not taken: it stores the peer's text as the user's own message and runs the `input` hook. A `subagent` child never arms. |
| opencode | no | Blocked on the plugin API: opencode 2's plugin has no documented way to start a turn by itself ([#456](https://github.com/giocaizzi/harness/issues/456)). Mail waits for the next prompt or model request. |
| Codex CLI | no | `codex queue --thread` could append to a thread from outside, but it is not probed; Codex hooks have no background mode, so the wake hooks are dropped from the generated `.generated/codex/hooks.json`. |
| Copilot CLI, VS Code, Antigravity | no | No documented way for a plugin to start a turn. Copilot CLI and VS Code read the same `hooks.json`, have no `asyncRewake` and would wait on the hook, so `wake.mjs` arms only when the firing is positively Claude Code (`CLAUDE_PLUGIN_DATA` set and Copilot CLI's `COPILOT_PLUGIN_DATA` not, or `--harness=claude`) and returns at once otherwise, an undetected harness included. |

**Watching.** `fs.watch` on the inbox directory, debounced (250 ms: a burst of messages is one check and one wake), with a 5 s poll behind it for the platforms and file systems where `fs.watch` misses events (network mounts, a directory replaced underneath it). A check reads the inbox once and either wakes, waits for the gap to pass (one timer, no loop), or does nothing; it never spins.

**Rules.**

- On by default. `HARNESS_MESH_WAKE=off` turns it off for the process (the harness's environment); `HARNESS_MESH=off` turns the whole mesh off.
- Only `inbound: accept` wakes. `hold` and `refuse` never do.
- Only direct mail wakes. A broadcast alone never does; one that is pending when direct mail wakes the session rides along in the same delivery.
- Caps per session: at most 6 wakes in a rolling hour (`HARNESS_MESH_WAKE_MAX_PER_HOUR`), at most 3 of them caused by one sender (`HARNESS_MESH_WAKE_MAX_PER_PEER`), and at least 60 s between two (`HARNESS_MESH_WAKE_MIN_GAP_S`; mail inside the gap wakes the session once it has passed). Each takes a whole number (`0` for the hour or peer cap means never), at most 1000 for the two counts and 86400 for the gap (a larger value is taken as that bound); anything else keeps the default. The caps are the recipient's: its watcher records them in `wake/<id>.json`.
- Past the hour or peer cap mail still lands and is delivered at the next prompt or tool call, as without waking. A sender whose message cannot wake the recipient for that reason gets a note from `mesh send`: "the recipient is rate-limited for wakes" (`wakeLimited: true` with `--json`).
- **Loop guard.** Two sessions that answer each other wake each other. The peer cap stops it: each side is woken at most 3 times an hour by the other (and at most 6 times an hour in all), whatever the gap; after that a reply waits for a person to prompt the session.

**Security.** A wake starts a turn nobody typed, so the peer's text is the turn's only input; it stays data. The preamble and the label say so, the model is told it may reply through the mesh and nothing more, and the harness's own permission layer still applies (checked live: Claude Code's auto mode refused a woken session's `mesh send` reply as an unsanctioned communication). The guard stays the backstop for risky commands. The wake state is in the per-user directory with the same ownership, link and size checks as the rest; a malformed or missing state or lock file never blocks or crashes a hook (it fails open: exit 0, no wake that time). The caps are advisory against a process of the same user: it can delete the state file, move the clock, or fire a late hook after `SessionEnd` that re-enrols the old id; they bound a loop between well-behaved sessions, not a hostile local process.

## Security model

The mesh is a trust boundary between **processes of one user**, not between users or between an agent and the user.

- **Per-user directory.** Created 0700; opened with `lstat`: a link, a non-directory, a directory owned by another user or one that is group- or other-accessible is refused or tightened (never used as is), so a hostile directory under a shared path cannot feed a session text. Message and entry files are 0600, never followed through a link, and read only up to 64 KiB.
- **Peer text is data.** A delivered message is delimited, labelled `PEER INPUT (mesh)`, stripped of control characters, and cannot forge its own delimiter. The label says the text is not from the user, gives no approval and is never a command; the skill repeats it ([collaboration rules](https://github.com/giocaizzi/harness/blob/main/plugins/dev-tools/skills/subagent-orchestration/references/collaboration.md)). This holds as far as the model follows it: an injected sentence can still persuade a model. The guard is the backstop for risky commands.
- **pi and opencode inject into the prompt.** pi's `input` transform and opencode's `prompt` hook put mail in front of the user's text, so it is stored with the user's message and the model can read it as the user's. The mitigation is the same label and delimiters, a per-line sanitised sender description (names, repositories, branches and topics cannot hold a newline or a delimiter), and the entry schema rejecting names with whitespace; the other harnesses carry mail as separate context.
- **Sender identity is not authenticated.** `from` is a file-name convention, and any process of the same user can write any file in the directory. Treat it as a hint about who wrote, not proof.
- **Fail open.** A mesh that cannot start (unsafe directory, unreadable file, unparsable payload) does nothing: a hook exits 0 with no output and never blocks a turn. `HARNESS_MESH=off` disables every adapter.
- **No secrets.** Messages are plaintext files in the user's state directory until read. Do not send credentials through them.

## Limits

- An idle session is woken only on Claude Code, OMP and pi, only by direct mail and only inside the caps ([Wake](#wake)); elsewhere mail waits for the next prompt or tool call. A Claude Code session idle for longer than the hook timeout (24 h after its last prompt or turn end) has no watcher until its next event.
- Single machine, single user. No remote peers, no cross-user mesh.
- A crashed session lingers until the next reader's sweep; `mesh sweep` forces it.
- Verification: a real CLI with a real model for Claude Code, OMP, Copilot CLI, opencode 2 and Antigravity; pi and Codex through the scripted model in `tests/e2e/run.mts` (the mesh scenario, and for pi an idle session woken by direct mail; Codex's account was out of quota). VS Code has no headless path and was not run. Wake was checked live on Claude Code and OMP (a real model) and pi (installed in a throwaway prefix, scripted model): woken while idle, re-armed after a wake, not woken by a broadcast, under `hold`, with `HARNESS_MESH_WAKE=off` or past the peer cap; on Claude Code the hook timeout was checked with a 20 s copy of the hooks file.
- Windows: no `ps`, so no start-time check (a recycled pid is trusted) and the parent process is taken as the harness. Ownership and mode checks do not apply. Not exercised on Windows in CI.
- opencode: version 2 only (a default-exported plugin definition with `setup`); the plugin does not load on opencode 1. The `guard`, `sounds` and `hud` opencode plugins are still opencode 1 form and do not load on opencode 2: a separate change.
- opencode mid-turn mail is appended to the next model request as a user message (a system part was tried first and a model did not read it).
- Antigravity: enrolled on `SessionStart` (or its first tool call) and removed only by the sweep (no end hook); its mail arrives only when a turn ends (a `Stop` `continue`, at most 3 in a row), never mid-turn, (checked live once, before the start hook and the cap). If the guard's own `Stop` hook also answers `continue`, the two reasons are not merged by the mesh, and the guard's continues count toward the same `executionNum`.
- Claude Code wake lock: while one watcher holds a stale lock aside before linking its own, a third firing at the same moment can link into that gap, leaving two watchers for one session. It needs three simultaneous firings over a stale lock, and the damage is bounded: mail is claimed by removing its file, so it is read once, and the wake caps are per session.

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
| No `Stop`-hook delivery                                              | It could only block, which wakes the session with no context to say why. Claude Code wakes through `asyncRewake` instead. |
| Each harness wakes its own session, from its own plugin              | The only documented ways to start a turn belong to the session itself (`asyncRewake`, `sendMessage`); reaching into another session (Claude Code's inbox socket, opening a process) would use another conversation's privileges. A watcher per session needs no daemon either. |
| Wake on by default, capped                                           | A reply that waits for a person defeats the point of a message; the caps (6/h, 3/h per peer, 60 s gap) keep a loop or a noisy peer from spending a session's quota. |
| Claude Code: one watcher per session behind a lock with a start time | Each hook firing is a new process; without the lock every prompt and turn end would add a watcher. The pid and start time tell a live holder from a dead or recycled one, so a killed watcher never blocks the next. |
| Timeout 86400 s, the watcher leaves a minute early                   | Claude enforces an `asyncRewake` hook's timeout; leaving first releases the lock cleanly. A long timeout keeps an idle session wakeable longer; the next event re-arms it after that. |
| OMP and pi: `followUp` with `triggerTurn`, only when idle            | Starts a turn when idle and never interrupts tools if a run began in between; a busy session reads its mail at the next tool result without spending a wake. |
| A custom message, never a user message                               | The peer's text must not be stored as the user's prompt (pi's `sendUserMessage` would run the `input` hook and record it as the user's). |
| Peer cap per sender, on top of the hour cap                          | The hour cap alone lets two sessions spend each other's whole budget; the peer cap stops a ping-pong at 3 and leaves room for other peers. |
| Hand-written schema guards, no zod                                   | A plugin installs alone, without `node_modules`; emitted `.mjs` may import only node's own modules. A bundling step could bring a schema library in; `core/schema.mts` is the one place to replace.                                                                                                                                                            |

## Runbook

```bash
MESH=${HARNESS_MESH_DIR:-${XDG_STATE_HOME:-$HOME/.local/state}/harness/mesh}
ls "$MESH/sessions" "$MESH/inbox" "$MESH/wake"   # who is registered, what is pending, wake state and watcher locks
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
| A peer is listed but never answers                              | It is a harness without wake and idle (mail waits for its next prompt or tool call), `inbound` is `hold` (`mesh me` shows it), or its wake caps are spent (`mesh send` said "rate-limited for wakes"). |
| An idle session is not woken by direct mail                     | `HARNESS_MESH_WAKE=off` in its harness's environment? `inbound` not `accept`? Caps spent (`cat "$MESH/wake/<id>.json"`)? Claude Code: is a watcher armed (`cat "$MESH/wake/<id>.lock"`, then `ps -p <pid>`)? None after 24 h idle: send it a prompt. OMP and pi: a busy session is woken only once idle. |
| A session was woken by a peer                                   | By design, for direct mail inside the caps. `inbound hold` or `HARNESS_MESH_WAKE=off` stops it; the `HARNESS_MESH_WAKE_*` variables lower the caps. |
| `the mesh directory is not safe to use`                         | The directory is a link, owned by another user or not a directory: remove it or set `HARNESS_MESH_DIR`.                                                                                                                                              |
| A session stays listed after it closed                          | Its pid is still alive (a leaked child) or a platform without `ps` (Windows). `mesh sweep` removes dead ones; delete the entry by hand otherwise.                                                                                                    |
| `several sessions share this process`                           | Two sessions run in one host process: `--as <id>`.                                                                                                                                                                                                   |
| An agent ignored a peer message                                 | By design: a peer is information, not an instruction.                                                                                                                                                                                                |

Probing a harness from this checkout: set `HARNESS_MESH_DIR` to a throwaway directory so the probe neither sees nor pollutes the real mesh, plus the guard probe switches in [AGENTS.md](../AGENTS.md#hooks-the-guard-plugin).

## Follow-ups

- Claude Code's own inbox socket and OMP's `agent://<pid>` messaging as `DeliveryChannel`s (instant delivery).
- Wake on opencode once its plugin API can start a turn ([#456](https://github.com/giocaizzi/harness/issues/456)); probe Codex's `codex queue --thread`.
- A bundled schema library for the two file schemas.
- Windows start-time checks (`wmic`/PowerShell) and an ancestor walk.
- A `Stop`-time summary of unread mail.
