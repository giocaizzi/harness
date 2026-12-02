---
name: unattended-runs
description: "Use before an overnight, autopilot or headless run, when launching a harness in an auto-approve mode (bypass, --allow-all, --auto, -a never), or when an agent hangs on a prompt nobody answers."
license: MIT
---

# Unattended runs

Nobody answers prompts, so every confirmation is either a hang (interactive session left open) or a refusal (headless run). Plan so neither happens.

## Before you start

- **Set `GUARD_UNATTENDED=1`** in the launching shell. The `guard` plugin then turns every risky-command ask into a deny that tells the agent to pick another approach, in every harness. Without it an open TUI waits at the prompt until morning.
- **An agent switches it on only for the run in front of it.** A session command (`export GUARD_UNATTENDED=1`; PowerShell `$env:GUARD_UNATTENDED='1'`) holds for the rest of the session, so run it only when the current request or brief says the run is unattended. Never infer it from earlier context: a finished unattended task, a resumed session or a summary does not carry it. When the user is back directing the work and a session command turned it on, turn it off (`export GUARD_UNATTENDED=0`; PowerShell `$env:GUARD_UNATTENDED='0'`).
- **Prefer headless** (`claude -p`, `copilot -p`, `codex exec`, `opencode run`, `pi -p`) over a TUI left open: a refused command ends in a different approach, not a hang. Headless runs cannot ask, so their risky commands never run.
- **One worktree per task** (`/wt`), every commit pushed and a draft PR from the first push (`github-pull-requests`, Branch lifecycle). The guard lets a worktree or branch whose tip origin holds be removed without an ask; its stop reminder about unpushed work only warns and never holds a stop.
- **Check quota and host first** (`host-hygiene`): an overnight fan-out hits the plan limit or the load cap while you sleep. Guard's host guard delays heavy builds and tests; on Claude Code the usage throttle refuses new subagents at 90 % only under `GUARD_THROTTLE=deny` (the default `warn` lets them start); elsewhere nothing does, so check quota yourself.

## What the agent must not rely on

Guard denies, and does not allow, these commands unattended; plan the work so they are not needed:

- `rm -r` outside a temp dir or a clean, pushed worktree
- `git worktree remove --force`, `git reset --hard`, `git push --force`
- `terraform apply` / `destroy`, `gh pr merge --admin`
- secret reads (`bw`/`bws get|list|run`, `security … -w`, `op read`, `pass show`, cloud secret managers, `printenv`/`env | grep TOKEN`, `cat .env`); inject a token with `VAR="$(<keyring read>)" <command>`, which passes

Dev mode (`--dev`, `<APP>_DEV=1`) is refused when `GUARD_UNATTENDED=1`: a relaxed check has no one watching its warning (see `repo-standard` `references/dev-mode.md`).

Leave anything that needs them in the final report for the human, with the exact command. Do not rewrite the command to dodge the pattern (`find -delete`, `git checkout -f`, a script that wraps it): the rule marks work that needs a person.

## Decisions nobody can answer

A spoke's open question (a `driver` reports the user's decisions instead of guessing them) has no one to answer it. Say in each brief that the run is unattended, then per question:

- **Cheap to undo** (code on a branch, a doc, a default): take the recommended option and write it in the PR body as "assumed X because Y", so review can overrule it.
- **Hard to undo** (data, a public interface or contract, a deploy or release, anything outward-facing): park that unit. Put the question in its PR or an issue and keep the other units going.

A workflow skill with its own question channel or budget overrides this.

## Auto-approve modes do not disable guard

Denies (pip/poetry in a uv repo, non-Conventional-Commit titles, skill reminders, host guard) hold in every mode and harness. Hooks run before the mode applies. Auto modes change only what the harness prompts for on its own, so do not pass an approve-everything flag to get past a guard deny; fix the command.

## Finish

End with a report that separates done, blocked-by-guard (command and reason), parked on a question, assumed (with where it is recorded) and left running. A run that stopped on a deny is a result, not a failure.

Mechanism, per-harness behaviour and limits: [Unattended and auto-approve runs](https://github.com/giocaizzi/harness/blob/main/docs/guard.md#unattended-and-auto-approve-runs).

Resuming after a network or host drop: the `subagent-orchestration` skill's network-drop reference.
