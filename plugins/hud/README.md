# `hud` plugin

Heads-up display for Claude Code (a mod), a status line for Claude Code, reply rewrites for pi (`adapters/pi.mjs`, loaded through `hooks/pi-entry.mjs`), running subagents in opencode's TUI (`hooks/opencode-tui.mjs`), and display-only reply rewrites and a focus view for OMP (`hooks/omp-entry.mjs`, a host wrapper over `adapters/omp.mjs`, declared in this plugin's `package.json` as `omp.extensions`). pi and OMP keep their own footer and status line. No skills or agents. Architecture and the install/verify runbook: [docs/hud.md](../../docs/hud.md).

## Parts

| Part | Where | Harness | What it shows |
|---|---|---|---|
| `token-weather` band | mod `AbovePrompt` | Claude | `[ cache %] [ TTL] [sparkline]`: last turn's cache hit rate, prompt-cache countdown, context over the last 8 turns. Indented one column like the status line. |
| PR and CI strip | mod `AbovePrompt` | Claude | `[ #56 ✓ 3/3]` the branch's PR or MR on GitHub, GitLab or Azure DevOps (click to open) and its passed checks (an hourglass while some still run; `merged` or `closed` once it is), `[↑2 ↓1]` unpushed work, `[~3 +120 -30 ?2]` uncommitted changes (files, lines added and removed, untracked). |
| `/weather` pane | mod `Pane` | Claude | Context chart, per-turn table, last turn's tokens, 5h and 7d history, TTL gauge. |
| Spinner | mod `Spinner` | Claude | ` Running`, ` Searching`, ` Editing`, … while a tool runs. |
| Limit forecast | mod `AbovePrompt` | Claude | `[ 5h full ~16:40]` when a window fills before it resets at the pace of the last turns. |
| Subagents | mod `AbovePrompt`, `/subagents` pane | Claude | `[ 2]` running subagents; the pane lists each with type, task, model, time, tokens and how it ended. |
| Turn footer | mod `TurnDuration` | Claude | `Baked for 3s · ↑10.0k ↓1.2k ↺90% $0.04` (↑ in, ↓ out, ↺ cache hit). |
| Tool rows | mod `ToolUse` | Claude | An icon per tool coloured by outcome, `+12 -4` on edits, the call's time. |
| `/ctx` pane | mod `Pane` | Claude | The context breakdown as a coloured grid with one row per category. |
| Reply rewrites | mod `AssistantMessage`; pi `message_end` | Claude, pi | Each a setting, with its glyph and colour (no colour on pi): `#123` / `!45` / `owner/repo#12` / `AB#77` as links with their open, merged, closed or draft state; absolute paths as `<repo> › path` and `file:line` opening the editor (`editor`: vscode, cursor, zed, idea, sublime, file, custom); commit SHAs as links; long URLs as `owner/repo#12`; ISO times as `13 Oct 20:56 (5h ago)`; ✓ ✗ ⊘ statuses with counts; tokens and keys masked to their prefix. Settings and defaults: [docs/hud.md](../../docs/hud.md#reply-rewrites). |
| `/refresh-refs` | mod `command.run`; pi command | Claude, pi | Forgets the looked-up states, files and commits so replies ask again (states also refresh by themselves after 5 minutes). |
| Status line | `StatusLine` mod hook | Claude | `┌[ model · effort] [ 55%] [ 5h 62% 2h15m] [ 7d 5% 3d4h] [ 1.84]` and `└[ path] [ branch *]`. |
| opencode subagents | opencode 2 TUI plugin (`hooks/opencode-tui.mjs`, slot `prompt.footer.status`) | opencode 2 | Each running subagent in the prompt footer's status row: `[ scout · <model> · <variant>]`. |
| Agent-panel rows | `AgentRow` mod hook | Claude | The subagent row with its model, effort, status, time, tokens, tool count and cost: `ticket-103  Ticket-run #103  Sonnet 5.5 · high · 3m 49s · ↓ 286.1k tokens · 12 tools · $0.31`. |
| Focus view | transcript presenter (`adapters/omp-focus.mjs`), `/focus` | OMP | Each prompt's tool calls as one line on its first call, `Searched for 1 pattern, read 2 files, ran 2 shell commands · 1 failed`, the rest hidden; `Ctrl+O` expands them. Off by default; `"viewMode": "focus"` in `hud.json` keeps it on. |

## OMP

No status line: OMP's native statusline owns the context, model and repository segments, and hud sets no `setStatus` key. hud adds the reference rule, the reply rewrites, the focus view and clickable web links. The rewrites are a synchronous assistant-text renderer: display only, interactive mode only, needing OMP's `extensionRenderers.assistantText` feature, with the stored message and provider context unchanged; hud returns Markdown with no terminal gate and OMP draws the links per its own `tui.hyperlinks` and `tui.showLinkUrl` settings; a status over RPC does not prove the renderer is on. The focus view (`/focus`) is a transcript presenter, display only, asked while `extensionRenderers.transcriptPresenters` is on; with that setting unset, focus turns it on for the running process ([docs/hud.md](../../docs/hud.md#omp)). Web links open on a plain click, under tmux too: hud points them at its claimed `hud-open` scheme and opens a clicked one with the system opener after validating it again; `"clickableLinks": false` in `hud.json` turns it off, and with `tui.mouse` unset hud turns it on for the running process, so native selection becomes Shift+drag ([docs/hud.md](../../docs/hud.md#omp)). Settings are read from `hud.json` in the directory OMP's `getAgentDir` returns (profiles and OMP's environment are OMP's; XDG data, state and cache do not move it). No band, pane or spinner. Restart OMP after installing; `/reload-plugins` does not load a new extension.

## Install

```bash
/plugin install hud@giocaizzi-harness          # Claude Code
pi install git:github.com/giocaizzi/harness      # pi (the whole repo)
omp plugin install hud@giocaizzi-harness         # OMP (after omp plugin marketplace add giocaizzi/harness), then restart
make install HARNESS=opencode                    # opencode 2, from a clone (TUI plugin in plugins/giocaizzi-hud/tui.js)
```

Claude Code status-line settings: [docs/hud.md](../../docs/hud.md#install).
