# `sounds` plugin

Toasts and configurable sounds for Claude Code (a mod), and the turn and context alerts with the default clips for pi (`hooks/pi.mjs`), Codex (a `Stop` hook, `hooks/codex.mjs`) opencode (`hooks/opencode.mjs`) and OMP (`hooks/omp.mjs`, declared in this plugin's `package.json` as `omp.extensions`). No skills or agents. Architecture and runbook: [docs/sounds.md](../../docs/sounds.md).

## Alerts and sounds

| Setting | Plays on | Default |
|---|---|---|
| `soundLimit5h`, `soundLimit7d`, `soundLimitSpend` | The window crossing 80%, 90%, 100% (with a toast) | `warn` |
| `soundContext` | Context crossing 80%, 90% (with a toast) | `alert` |
| `soundCacheExpiring`, `soundCacheExpired` | A minute before the prompt cache expires, and when it has (with a toast) | `ping`, `warn` |
| `soundDone` | A turn answered, at least `doneAfterSeconds` long (default 0) | `done` |
| `soundAborted`, `soundRefused`, `soundError` | A turn interrupted (also a message sent mid-turn), refused, or ended by an API error | `off`, `error`, `error` |
| `soundSubagent` | A subagent's turn ended | `tick` |
| `soundNeedsInput` | A permission prompt or a question waiting on you (also Codex and opencode) | `chime` |
| `notify` | System notification: a turn of at least `notifyAfterSeconds` (default 60) finishing or ending badly, Claude asking a question, the PR checks finishing (with `hud`) | on |

Each sound is a picker in `/config` over `off`, `chime`, `ping`, `alert`, `warn`, `error`, `done`, `tick`; `soundGain` sets the volume. Sounds play on macOS only.

## OMP

A completion is dispatched once per real end of a turn: `agent_end` with no continuation or pending async work, with the abort, error and context state the turn had; the terminal bell and notices need a UI. Dispatch is not playback: `afplay` runs on macOS only, and another platform or a missing player plays nothing and fails nothing. No limit or cache alerts. Restart OMP after installing; `/reload-plugins` does not load a new extension.

## Install

```bash
/plugin install sounds@giocaizzi-harness     # Claude Code
codex plugin add sounds@giocaizzi-harness    # Codex; trust the hook in /hooks
make install HARNESS=opencode                # opencode, from a checkout
omp plugin install sounds@giocaizzi-harness  # OMP (after omp plugin marketplace add giocaizzi/harness), then restart
```
