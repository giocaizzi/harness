---
name: subagent-orchestration
description: "Load first, before reading or editing code, when asked to plan, design, investigate, find a root cause, fix a bug, build a feature or review a change, or to spawn subagents, split work in parallel or pick a model."
license: MIT
---

# Subagent orchestration

Applies in Claude Code, Copilot CLI, Codex, opencode, pi, OMP and Antigravity. Load it first, before reading or editing code, whenever the main session is asked to plan, design, investigate, find a root cause, fix a bug, build a feature or review a change, and when spawning, escalating, waiting on a verdict or choosing a model or effort.

The main session (the hub) routes, tracks state and checks; typed agents do the work, each carrying the model and effort its role needs. Model is how capable, effort is how thorough: routine work runs on the smaller model, judgement on the larger one, and only verification of a sensitive change runs at higher effort.

## Who does what

This plugin's agents (`dev-tools:<name>` in Claude Code; a harness that lists agents by bare name uses the name, and Codex registers the worker as `dev-tools-worker`):

| Work | Agent |
|---|---|
| Lookups: find code, read logs, triage test output | `scout` |
| Edits whose every decision is already made: a written plan or a unit of one, a rename, a config rollout | `worker`, one per file-disjoint unit |
| Anything that needs judgement, however small: a plan, a design, an investigation, a root-cause fix, a feature, the fix for a review finding | `driver` (a plan-only brief to plan), which fans its edits out to `worker`s |
| Landing PRs that are already approved and decided: update the branch only when a conflict or a required up-to-date branch needs it (github-pull-requests rule 5), re-run CI, merge in the agreed order, clean up | the hub with the `land` skill for one or two PRs; a `worker` for a longer stack or one the hub should not wait on; never a `driver` |
| Work a `driver` failed twice on | `escalate`, briefed with both reports and the worktree |
| Review before merge | `reviewer` at the routine tier, raised on the spawn for a sensitive review; never edits production source code, but freely edits and maintains tests (tidying, compacting inefficiencies without losing scenarios, ensuring parallel execution, and committing x-failing test cases so the driver can pick them up and fix the source); it never reviews its own change |

- **The hub does only mechanical work itself:** a lookup it can answer in one or two tool calls, commits, CI and merge checks (commit hash, green CI, closing keyword, merged state), relaying between sessions and the user. It edits no files: a plan's edits, however fully specified, go to `worker`s. A judgement call on a gate or ruleset, such as lifting a protection rule, goes to a `driver` first.
- **Open-looking is not open.** A task that looks open-ended only because earlier CI failed, a branch is behind or a stack needs syncing is a worker's task when the decisions are made: write the brief with the order, the stop conditions (a red check that is not a trivial lint fix, a conflict that needs logic, anything touching a gate, a post-approval commit that is not a pure base merge (it needs `verify-merge-only.sh` proof or a new review round), a head that differs from the approved SHA) and send it to a `worker`. The surprise comes back to the hub, which then spawns a `driver`; do not pay for a driver on every run. Before choosing a driver, ask: can I list every decision in the brief? If yes, it is a worker.
- **The driver decides, workers edit.** A driver plans, splits the edits into units that touch disjoint files and spawns one `worker` per unit, all at once; it edits only the integration glue, or about 20 lines in at most 2 files. Where the harness lets a subagent spawn ([references/harnesses.md](references/harnesses.md)), the driver fans out itself; elsewhere it returns the split and the hub spawns the workers.
- **Raise only a sensitive review.** A review is sensitive when the change touches any of: security or input trust; auth and credentials; secrets and redaction; a kill switch or halt; merge and release gates; protected paths; a core process (what every run or every user goes through: billing, deploys, migrations, the routing and guard rules themselves); or when it is large or hard to reverse: 5 files or more, 150 changed lines or more (`git diff --shortstat <base>...`), or an effect a revert does not undo (data deleted or migrated, a release published, history rewritten). Spawn `reviewer` for it with `model: opus` and `effort: high` on the spawn. Every other review spawns `reviewer` with neither, and no other spawn passes a `model` or an `effort`. Nothing goes above `high`; `xhigh` or `max` only when the user asks. More effort catches missed edge cases but does not fix a wrong approach, so re-plan instead. Where the harness cannot raise a spawn, run the sensitive review in a session at the driver tier.
- **Fixes go back to the author's tier.** A `CHANGES` verdict goes to the `driver` that wrote the change (a message to it by name, or a new spawn briefed with the verdict and the worktree); a purely mechanical fix may go to a `worker`. When `reviewer` issues a `CHANGES` verdict, it commits any test refactoring and reproducible x-failing tests (`pytest.mark.xfail(strict=True)`, Vitest `test.fails`/`test.todo`, Go `t.Run` with `t.Skip("xfail: ...")`) on the branch. The driver that wrote the change picks up the branch, reproduces with the x-failing tests, implements the production source fix until the x-failing tests pass, removes the `xfail` / `todo` / skip markers, and verifies before requesting another review round.
- **The hub's own tier depends on the harness.** Where agents pin their own model (Claude Code; Copilot CLI through user settings), run the hub on the routine tier. In Codex, opencode and pi spokes take the hub's model (OMP too, unless the user's own configuration sets a model per role), so run the hub, or the judgement work in its own session, at the driver tier. Tiers and mechanisms per harness: [references/harnesses.md](references/harnesses.md).

A workflow skill that defines its own gate, question channel, round cap or model table overrides this skill where they differ.

## Briefs and reports

- **One unit, one worker, all at once.** N file-disjoint units are N `worker` spawns in a single message, never one worker for all of them or one spawn after another. Units that share a file go to the same worker, or run in sequence. Don't parallelize tightly coupled edits.
- **Parallel workers need their own files, or their own worktrees.** In Claude Code the `worker` definition gives each one an isolated worktree, branched from the default branch, so the brief names the base branch the worker starts from and the driver or hub merges each unit's branch into its own, pushes, then removes the worker's worktree and branch (`github-pull-requests`, Branch lifecycle). Workers never push or open PRs. Where the harness has no worktree isolation, workers share one checkout: the units must be file-disjoint and the hub serialises any that overlap.
- Brief a batch, not one issue per spawn: related issues that can land in one review go to one driver, one worktree and one PR (`github-pull-requests`, Landing a change), and the brief says so. The driver splits that batch into workers' units. Every brief says: one PR per coherent deliverable, workers never open PRs, a split only with a listed `Split-Reason:` (`github-pull-requests`, Branch lifecycle and rule 1), and dependent work: stack it (each layer on the one below, `github-pull-requests` rule 4); a stack layer needs no `Split-Reason`.
- A brief that ends in a PR names `github-pull-requests`'s Landing a change rules 4, 5 and 7-9 (stacking, the check on the merged tree, folding every related finding in before review, and what may change after a verdict), and the self-check before hand-back ([references/pre-review.md](references/pre-review.md)). The hub lands approved PRs together with `land`'s `land-many`, never one at a time.
- **Report once, then stay quiet.** A spoke or peer that has delivered its report sends nothing more until it is asked or its state changes: an idle notice that restates a delivered report costs the receiver a turn. Say so in the brief.
- Say in every brief whether the run is attended, and check each report's evidence before relying on it.
- **Open questions go to the user, one at a time.** A `driver` or `escalate` reports the decisions that are the user's instead of guessing. Attended, name the spawn so it can be messaged, ask the user each question with the question tool, then send the answers to the same spoke so it keeps its context. Where it cannot be messaged, a new spawn's brief carries its report, the answers, and its worktree and branch, so it continues instead of starting over. Unattended, `unattended-runs` decides.
- Other running sessions, channels between agents, verdicts and review rounds: [references/collaboration.md](references/collaboration.md). The author's self-check before review: [references/pre-review.md](references/pre-review.md).

## Waiting on other agents

A wait ends on every terminal outcome, never on success alone: a loop until a PR merges never returns once a required check fails. Wait with `land`'s `forge-watch.mjs`: `--pr` for a PR, `--run` for a run, `--commit` for a commit's CI, `--review` for the next review on a PR; each keeps its deadline inside the command. The guard denies `gh pr checks --watch`, `gh run watch` and poll loops. Inside a teammate, wait in the foreground ([collaboration.md](references/collaboration.md#durable-verdicts)).

- **The deadline lives inside the command** (`forge-watch --timeout`): the command exiting is what wakes the session. In an interactive Claude Code session the Bash tool's timeout is ignored for a background command; a Monitor wakes the session when its `timeout_ms` expires (at most 30 min).
- Where a background exit is not known to wake the session (not checked in Copilot CLI, Codex, opencode or pi), also set that harness's own timer when it has one. After one bounded silent wait, inspect the spoke status and the named process or worktree before waiting again; report a missing or terminal spoke instead of passively waiting.
- After a network or host drop, check each PR and session before resuming: [references/network-drop.md](references/network-drop.md).

## Gotchas

- Built-in Plan and Explore agents run on the session's model and ignore `CLAUDE_CODE_SUBAGENT_MODEL`: plan with `driver`, look up with `scout`.
- An untyped spawn (`general-purpose`, `claude`) inherits `CLAUDE_CODE_SUBAGENT_MODEL` or the session's model, so a `/model` switch on the hub silently re-prices it: spawn `worker` instead.
- `CLAUDE_CODE_SUBAGENT_MODEL_FORCE=1` drops every agent's own model and breaks the routing, and `CLAUDE_CODE_EFFORT_LEVEL` overrides every spawn's effort, the raise included: leave both unset.
- A per-spawn `effort` needs Claude Code 2.1.292 or later; an older one runs the reviewer at its definition's effort.
- Claude Code nests subagents three layers below the hub by default (`CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH`; `1` turns nesting off), so a driver spawns its own workers. `worker`, `scout` and `reviewer` have no spawn tool, so they are leaves. At the limit the spawn tool is withheld: the driver returns the split.
- A nested spawn's report is lost once its parent's turn ends: a reviewer posts its verdict to a durable channel ([collaboration.md](references/collaboration.md#durable-verdicts)).
- With agent teams off, a named spawn stays an ordinary subagent, tracked in telemetry. With agent teams on, a spawn from the main session that has a `name` starts as a teammate instead: its requests carry no agent id or name, so its spend is unattributed, and it runs in the main checkout whatever its definition's `isolation` says. Keep agent teams off, and name a spawn only when you will message it, which an attended `driver` always gets.
- In Codex, opencode and pi an agent's model pin does nothing: it runs on the session's model.
- In OMP, spawn through its native `task` tool, ask the user through its native `ask` tool and load a skill by reading `skill://<name>`; never load pi's subprocess `subagent` tool there. OMP discards the Claude `model` and `effort` aliases in an agent file, so an agent runs on the session's model unless the user's OMP configuration overrides it for that role; a spawned child has its own agent identity, which guard keys its per-agent reminders on.
- Escalating is a spawn, never `/model` on the hub: a switch re-pays the prompt cache for the whole conversation.
- A typed agent that is missing (its plugin not installed): stop and say so. A capacity, rate-limit or tool-dispatch failure is different: when the scope is already approved, report it, retry or reassign that unit once, then surface it if capacity is still unavailable. Do not replace it with a general-purpose agent, which inherits an uncontrolled model.
