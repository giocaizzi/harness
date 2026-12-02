# Usage guide

Every feature this marketplace ships, how to call it and how to tune it. New here: [quickstart.md](quickstart.md). Install and update: [install.md](install.md). What each harness supports and why: [compatibility.md](compatibility.md). Internals of each plugin: [guard.md](guard.md) (what it writes: [guard-events.md](guard-events.md)), [hud.md](hud.md), [sounds.md](sounds.md), [mesh.md](mesh.md).

## How you call things

There are four kinds of feature, and you call each one differently:

| Kind | Plugins | How it starts |
|---|---|---|
| Skills | `dev-tools`, `python`, `go`, `javascript`, `foundations`, `infra` | **By itself** when the request matches its description ("open a PR" loads `ship`), or **by you** with its slash command. |
| Agents | `dev-tools` (`scout`, `worker`, `driver`, `reviewer`, `escalate`), `foundations` (`api-reviewer`) | **By the main session**, which routes to them on its own (judgement work to `driver`, edits to `worker`, lookups to `scout`, review to `reviewer`). Name one to force it ("use scout to ..."). |
| Hooks | `guard`, `sounds`, `mesh` | **Never called.** They run on their own around tool calls, prompts and turns. |
| Display | `hud` | **Always on**, plus a few slash commands for panes. |

Calling a skill yourself, per harness (full table with agents and the rest: [compatibility.md](compatibility.md#user-level-setup)):

| Claude Code | Copilot CLI | VS Code | Codex | opencode | pi |
|---|---|---|---|---|---|
| `/dev-tools:ship` | `/ship` | ask in words | `$dev-tools:ship` | `/ship` | `/skill:ship` |

Anything after the name is its argument: `/dev-tools:wt 42`, `$dev-tools:land 128`, `/skill:ship draft`. Asking in words ("land PR 128") works everywhere.

## Skills

### Task workflow (`dev-tools`)

The skills that carry one change from start to merge, in order:

| Step | Skill | Argument | What it does |
|---|---|---|---|
| 1. Start | `wt` | issue number or slug | Creates `.claude/worktrees/<slug>` at the main checkout's root on a `<type>/<slug>` branch from the fresh default branch; removes worktrees origin already holds and checks quota first. |
| 2. Ship | `ship` | `ready` (optional) | Splits the diff into small Conventional Commits, pushes every commit, opens a draft PR on the first push; `ready` marks it ready once the check passed. |
| 3. Fix | `pr-fix` | PR number (optional) | Reads unresolved review threads and failing CI, fixes them, commits and pushes. |
| 4. Land | `land` | PR number, or several (optional) | Waits for CI (`ci-watch`: job steps, fail-fast log tail), fixes trivial failures, waits until the PR ends however it ends (`wait-pr`: merged, closed, a failed required check, a branch behind or in conflict, or a timeout), merges through auto-merge or the queue (a direct squash merge after every check passed where auto-merge is unavailable, never `--admin`), syncs main, removes the branch and worktree (several approved PRs land together with `land-many`; a branch left behind by a squash-merged integration branch is resynced with `resync-after-squash`; a push after the review verdict is proven a pure base merge with `verify-merge-only`), then verifies the change where it lands (deploy and health, rendered dotfiles, installed plugin version, release tag). Also answers `/verify`. |
| Any time | `docs-sync` | path (optional) | Updates the docs, runbooks, README and `AGENTS.md` that the current diff made stale. |
| Any time | `standup` | scope, `detail` or `explain <topic>` (optional) | Plain-language status of the current work: a 3-line story, a numbered "Needs you" list you approve with `all` or `all but 2`, then done and in flight; `detail` adds PR numbers, SHAs and leftovers, `explain <topic>` explains one part of the work with every term glossed. |

Example session:

```text
/dev-tools:wt 42
add retry with backoff to the uploader
/dev-tools:docs-sync
/dev-tools:ship
/dev-tools:land
```

### Reference skills (`dev-tools`)

These load by themselves when the work touches their subject; call them by name to apply one on purpose.

| Skill | Loads when you ... |
|---|---|
| `conventional-commits` | write a commit message or PR title, rewrite history |
| `semver` | decide whether a change is breaking, plan a release, review a version bump |
| `releases` | release, publish, tag, hotfix or yank a version; set up a release pipeline or choose a release tool |
| `release-please` | work in a repo that uses release-please: its Release PR, config and version files |
| `github-pull-requests` | open, split, stack or merge PRs; set up rulesets or a merge queue |
| `ci-cd` | write, review or debug any CI/CD pipeline; CI is slow, flaky, costly or serial |
| `github-actions` | write or debug a `.github/workflows/` file, run `actionlint`, `gh run` or `gh workflow` |
| `repo-standard` | set up or audit a repo (CI, settings, publishing) on GitHub, GitLab or Azure DevOps |
| `secrets-handling` | touch credentials, tokens, `.env`, a keyring or a vault (Bitwarden details in its `references/bitwarden.md`) |
| `host-hygiene` | run heavy builds, emulators, full test suites or parallel agents; the host is slow |
| `subagent-orchestration` | start work that needs a plan, design, investigation, fix or review (to route it); spawn subagents, pick a model or effort, coordinate with other running sessions |
| `unattended-runs` | start an overnight, headless or auto-approve run |

`host-hygiene` also ships scripts the agent runs for you: `heavy.sh` (admits each command by weight: light, medium or heavy), `lease.sh` (exclusive use of a device or port), `register-service.sh`, `memory-lint.mjs` (report-only memory lint), `repo-sweep.mjs` (the branch lifecycle applied to a repo's worktrees, branches and stashes; dry run by default, [repo-cleanup](repo-cleanup.md)), `sweep-stale.sh --plugins` (outdated Claude Code plugin versions), with `.ps1` twins for the shell scripts on Windows. Where they live per harness, so a brief names the right path: [compatibility](compatibility.md).

### Language skills

| Plugin | Skill | Loads when you ... |
|---|---|---|
| `python` | `python-development` | write, review or scaffold Python 3.14+ on the Google Python Style Guide (uv, ruff with every rule on, mypy --strict, module imports, design, layout) |
| `python` | `python-testing` | write, fix or review pytest tests (factories over fixtures, fakes over mocks, hypothesis, snapshots, async, flaky or slow tests) |
| `go` | `go-development` | write, review or scaffold Go (go.mod and `go tool` deps, golangci-lint v2, errors, context, slog, concurrency, process supervision, goreleaser) |
| `go` | `go-testing` | write or review Go tests (table tests, fakes, golden files, synctest, fuzzing, benchmarks, race detector) |
| `javascript` | `javascript-typescript` | write, review or scaffold TS/JS or Node on the Google TypeScript Style Guide (TS 7, pnpm, ESLint 10, strict tsconfig, design) |
| `javascript` | `typescript-testing` | write, fix or review Vitest tests (fakes over mocks, fake timers, MSW, fast-check, flaky or slow tests) |
| `javascript` | `react` | write or review React 19+ |
| `javascript` | `nextjs` | work in a Next.js (App Router) project |
| `javascript` | `atomic-design` | structure a UI kit or component folders, or set up architecture lint |
| `python` | `fastapi` | write FastAPI routes, schemas, dependencies, tests |
| `python` | `sqlalchemy` | define models, write queries, manage sessions and migrations |
| `foundations` | `domain-driven-design` | design bounded contexts, aggregates, ports and adapters |
| `foundations` | `system-design` | design or review a system or infrastructure change: components, data, failure modes, trade-offs |
| `foundations` | `architecture-fitness` | keep an architecture honest with fitness functions and dependency checks |
| `foundations` | `api-design` | design an API contract: resources, errors, versioning, compatibility |
| `foundations` | `design-patterns` | pick or apply a design pattern when a concrete design problem calls for one |
| `infra` | `terraform` | write or change Terraform/OpenTofu, modules, state, plan/apply in CI |
| `infra` | `docker` | write or change a Dockerfile, compose file, image build |
| `infra` | `kubernetes` | write or change Kubernetes manifests, Helm charts, Kustomize overlays, operators |

## Agents

| Agent | Plugin | Used when | Model |
|---|---|---|---|
| `scout` | `dev-tools` | you need something found or read: code, logs, test output. Read-only; answers with `file:line` evidence. | cheapest (Claude: Haiku, `low`) |
| `worker` | `dev-tools` | an edit whose every decision is made: a written plan, a rename, a config rollout, one unit of a driver's split (several run in parallel). Stops on any unsettled choice. | routine tier (Claude: Sonnet, `medium`) |
| `driver` | `dev-tools` | a hub hands off judgement work: investigate, plan, split, fan the edits out to `worker`s, integrate, fix review findings | driver tier (Claude: Opus) |
| `reviewer` | `dev-tools` | a change needs review by someone who did not write it | routine tier (Claude: Sonnet, `medium`); a sensitive review raises it on the spawn to Opus at `high` |
| `escalate` | `dev-tools` | a `driver` failed twice on the same problem | strongest (Claude: Fable) |
| `api-reviewer` | `foundations` | you want an API security review: vulnerabilities, RBAC leaks, compliance. Read-only; posts a verdict like `reviewer` | driver (Claude: Opus, `medium`) |

To force one, name it ("use scout to list every place we read `GUARD_` env vars"). Per harness: Claude Code `/agents` lists them; Copilot CLI `/agent` picks one; opencode `@scout`; Codex and pi by asking (pi runs them through its `subagent` tool). Models per harness: [compatibility.md](compatibility.md).

## guard: what it does to the agent

You never call guard. You see it when it denies or asks:

| You see | Why | What to do |
|---|---|---|
| A commit or PR command denied once with "load skill X" | The first `git commit`, `gh pr create/merge`, `git worktree add`, or release command of a session needs the matching skill loaded first. | Nothing: the agent loads it and retries. |
| A `gh pr create` denied: "PR #N already touches ..." (`pr-batch`) | Another open PR of yours changes the same files and no running session owns its branch: one PR per coherent deliverable. A stack layer (a PR built on your open PR and opened with `--base` on that PR's branch or a branch above it) needs nothing: the layer below is not an overlap. A create to the default branch is still an overlap. | Nothing: the agent commits to that branch. A real split names `Split-Reason: separate-release`, `sensitive-change`, `forced-stack` or `other-owner` in the PR body; any other value is denied. |
| A `gh pr create` denied: "This branch builds on your open PR #N ..." (`stack`) | The branch carries the commits of another open PR of yours but the new PR targets the default branch, so it would repeat them. Denied every time. | Nothing: the agent retries with `--base <that branch>` and, where stacked PRs are enabled, `gh stack link`; no Split-Reason needed. If the work does not depend on that PR, it rebuilds the branch from the default branch. |
| A "Stack hint" note after `git switch -c`, `git checkout -b`, `git branch` or `git worktree add -b`, or before a first `git push` | The new branch starts from, or already carries, an open PR of yours: it is a stack layer. Once per branch. | Nothing: the agent opens the PR with `--base <that branch>` (or `gh stack add`). |
| A `git push` or `gh pr create` denied: "Secret scan found ..." (`push-scan`) | gitleaks found a secret in commits the push would publish. | Remove it from those unpushed commits and rotate it if it was ever shared; [repo-cleanup](repo-cleanup.md#push-safety). Never `--no-verify`. |
| `git commit -m "..."` denied: not a Conventional Commit | Subject must be `type(scope): summary`, types `feat fix perf refactor revert docs style test build ci chore`. Also PR titles. | Nothing: the agent rewrites it. |
| A permission prompt starting `Risky command:`, with `Would affect:` | It says what the risky part does and where (`Deletes recursively: sub/build`, `on host.example`), the step on its own and the rule. Risky command: `rm -r` (any spelling, `Remove-Item -Recurse`, `rd /s`), `find -delete`, `git push --force`/`--mirror`/`--prune` or deleting main, `git reset --hard`, `git clean -f`, `git checkout .`/`git restore .`, `git stash drop`/`clear`, `git branch -D`, `git rm -f`, `git worktree remove --force`, `git update-ref -d`, `git filter-repo`, `terraform`/`tofu apply/destroy`, `gh pr merge --admin`, data-loss deletes outside git (`docker volume rm`/`prune`, `docker system prune`, `docker rm -v`, `docker compose down -v`, `gh repo|release|secret delete`, `gh api -X DELETE`, `kubectl delete`, `helm uninstall`, `gcloud`/`az … delete`, `dd of=/dev/…`, `mkfs`), also behind `git -C dir`, inside `bash -c`, `eval`, `ssh` and `docker exec`. Deletes under a temp dir, of a clean, pushed or merged worktree, of git-ignored build output (`node_modules`, `dist`, `.venv`, ...) and of a pushed or merged branch skip it. | Read the summary and preview, then allow or deny. A risky step inside a chain of more than 3 commands, or next to other commands in `bash -c`/`ssh`, is denied instead: the agent re-runs it on its own. |
| A note after `sed -i`, `echo > file` or inline Python writing a file | The agent edited a file through the shell, which skips the post-edit lint and the docs hints. Once per session. | Nothing: the agent switches to its edit tool. |
| A permission prompt naming `secrets-handling` | A command that reads or prints a secret: `bw`/`bws` get/list/run/unlock/login/export, `security find-generic-password -w`, `chezmoi secret keyring get`, `op read`, `pass show`, `gcloud secrets versions access`, `az keyvault secret show`, `gh auth token`, `gcloud auth print-access-token`, a bare `env`/`printenv` dump, `printenv`/`env \| grep TOKEN`, `echo $GITHUB_TOKEN`, any reader of `.env`, `~/.aws/credentials` or a private ssh key. A token injected with `VAR="$(…)" ./script` does not ask. | Allow when the task needs it; the value must not reach the chat. |
| `pip`/`poetry` denied: "This repo uses uv" | The repo has `uv.lock` (or a plain `pyproject.toml`). In a poetry or pip repo it runs, with a one-time note. | Nothing: the agent switches to `uv`. |
| A heavy build or test run denied once | Load over 30, CPU over 90 % or under 20 GB free disk. | Wait, or let the agent wrap it in `heavy.sh`. |
| A toast "Plan usage is at 9x %" on a subagent spawn (Claude Code) | A plan window is at 90 %; the subagent still starts (`GUARD_THROTTLE=warn`, the default). With `ask` you get an Allow/Deny prompt; with `deny` the spawn is refused. | Nothing, or pick another `GUARD_THROTTLE` mode. |
| The agent keeps working after it said "done" | `make check` failed on stop (only when the repo changed since the last green run), or, in a run a runner registered, its result file is missing or invalid. | Nothing: it fixes the failure once (the result file within two tries, or until it passes when the runner registered a checker), then may stop. |
| Every tool call guard sees denied with `run-registration`, and the stop blocked | A runner's run is not registered correctly: the registration failed to load or validate. | Nothing the agent can fix: the runner registers the run ([guard.md](guard.md#run-contract-v3)). |
| In an unattended run, a command denied for naming a protected label, a gh alias or a protected path (`run-label`, `run-config`, `protected-path`), also for an edit tool | The runner's registration protects its approval and takeover labels and its paths; the agent never touches them. | Nothing: the agent works around it or reports it. |
| Shellcheck/PSScriptAnalyzer findings after an edit | An edited `.sh`/`.bash`/`.ps1` has lint findings. | Nothing: advice for the agent. |

It also keeps the machine awake while the harness runs.

Settings are env vars, set in the shell that starts the harness (or the `env` block of Claude Code's settings):

| Variable | Default | Effect |
|---|---|---|
| `GUARD_UNATTENDED=1` | off | Every risky ask becomes a deny, and Claude Code parks its permission asks at once. Use for overnight and headless runs (`unattended-runs` skill). Set it in the launching shell or Claude Code's settings `env`; a command that exports it in the session holds for the rest of the session ([guard.md](guard.md#unattended-and-auto-approve-runs)). |
| `GUARD_RULES` | every rule on | Switches rules on and off by id, e.g. `-awake,-lint` or `none,risky,run-labels,protected-paths,result-gate`; the older switches below still work. A registered run keeps the rules its manifest requires ([guard.md](guard.md#rule-toggles)). |
| `GUARD_STOP_CHECK=off` | on | Turns off `make check` on stop; `force` runs it even on a strained host (CI). |
| `GUARD_LIFECYCLE=off` | on | Turns off the session repo sweep and the branch-lifecycle reminder on stop ([repo-cleanup](repo-cleanup.md)). |
| `GUARD_PUSH_SCAN=off` | on | Turns off the secret scan before a push; for tests and probes only ([repo-cleanup](repo-cleanup.md#push-safety)). |
| `GITLEAKS_PRIVATE_CONFIG` | unset | Path to a gitleaks config of names that must not reach a public repo; when set, pushes to a public repo get a second scan with it. |
| `GUARD_HOST_LOAD_CAP`, `GUARD_HOST_CPU_CAP`, `GUARD_HOST_DISK_FLOOR_GB` | `30`, `90` (%), `20` | Caps of the host rule (a heavy build or test is denied once per session on a strained host unless it runs through a script named `heavy` or `lease`, `.sh` or `.ps1`) and of the stop check's deferral: Unix one-minute load, Windows CPU percent, free disk in GB. A positive plain decimal (`60`, `12.5`); anything else falls back to the default. Read from the hook process's environment: the harness's launch environment, Claude Code's settings `env` included, never the command text; whoever can edit those settings can set them ([guard.md](guard.md#decisions)). |
| `GUARD_HOST_CHECK=off` | on | Turns the host rule and the stop check's strain deferral off, for a sandbox or container whose load reading reflects a shared VM. Set in the launching shell or Claude Code's settings `env` (whoever can edit them can set it); a command that sets it changes nothing ([guard.md](guard.md#decisions)). |
| `GUARD_RESULT_GATE=off` | on | Turns off the result gate: in a registered run, a stop is held (an unattended run's until the result passes, an attended run's at most twice) while the run's result file is missing or invalid. It turns off the result check only, never a registration failure. The gate's counters live in guard's data dir, which the agent can write: no count releases an unattended run, and an attended run's block may be skipped ([guard.md](guard.md#run-contract-v3)). A verifier or other side session started with the run's variables sets it. |
| `GUARD_STOP_TIMEOUT_MS` | `300000` | Time limit for that check; a timeout defers it to the next stop, never blocks. |
| `GUARD_ASK_TIMEOUT_MS` | `60000` | Claude Code: an unanswered permission prompt is parked after this (the agent is told nobody answered and to carry on, not that you denied it); `0` turns it off. |
| `GUARD_THROTTLE` | `warn` | Claude Code: what a subagent spawn does once a plan window is at 90 %. `warn` starts it with a toast, `ask` puts it in an Allow/Deny prompt (parked like any ask: after `GUARD_ASK_TIMEOUT_MS`, at once under `GUARD_UNATTENDED`), `deny` refuses it, `off` turns the throttle off. Any other value is `warn`. |
| `GUARD_OTEL=off` | on | Sends no guard telemetry, whatever the OTel endpoint (`make test` sets it). |
| `GUARD_OTEL_EXPORTER_OTLP_ENDPOINT`, `GUARD_OTEL_EXPORTER_OTLP_HEADERS` | unset | Send each deny and ask to Grafana as logs ([guard.md](guard.md#grafana)). |
| `GUARD_TRACEPARENT` | unset | A W3C `traceparent` a runner sets for a traced run: each decision record carries its trace and span ids; a malformed value is ignored ([guard.md](guard.md#grafana)). |

The run registration (`AGENT_RUN_MANIFEST`, whose `result.checker` is the gate's checker) and the other `AGENT_RUN_*` variables are set by a run's runner, not by you: [guard.md](guard.md#run-contract-v3).

A repo with a slow suite defines a `check-fast` make target; the stop hook runs that instead of `check`.

With that telemetry in Loki, `/agent-review` in a session opened in a clone of this repo reviews cost, skill use, guard reminders and subagent routing for the week ([agent-review.md](agent-review.md)).

## hud: what's on screen

Claude Code shows everything; pi and opencode a subset ([compatibility.md](compatibility.md)). Sample output for each part: [hud plugin README](../plugins/hud/README.md).

| Part | Where | Shows |
|---|---|---|
| Status line | bottom two lines | user@host, branch and dirty mark, GCP project, session; path, model, context %, 5h and 7d limits with reset time, cost |
| Agent-panel rows | under the prompt, one per subagent | the default row (name, task, time, tokens) with the subagent's model and effort |
| Band | above the prompt | cache hit %, prompt-cache countdown, context sparkline; the branch's PR with CI (click to open); unpushed and uncommitted work; a forecast when a limit will fill before it resets; running subagents |
| Spinner | while a tool runs | the tool's verb |
| Turn footer | under a turn | duration, tokens in and out, cache hit %, cost |
| Tool rows | each tool call | icon coloured by outcome, `+N -N` on edits, time |
| Reply rewrites | in replies | `#12` and commits as links with their state, paths shortened and opening your editor, long URLs shortened, ISO times in local time, pass/fail as ✓ ✗ ⊘ with counts, secrets masked |

Commands:

| Command | Harness | Opens |
|---|---|---|
| `/weather` | Claude Code | context chart, per-turn table, last turn's tokens, 5h and 7d history, cache TTL |
| `/ctx` | Claude Code | the context breakdown as a coloured grid |
| `/subagents` | Claude Code | every subagent: type, task, model, time, tokens, outcome |
| `/refresh-refs` | Claude Code, pi | forgets cached PR/issue states, files and commits so replies look them up again |

The status line needs one line in settings; see [hud.md](hud.md#install).

Settings: Claude Code `/config`, rows `hud.*`; pi `~/.pi/agent/hud.json`. Each `reply*` setting takes `on`, `off`, `no-glyph`, `no-colour` or `plain`.

| Setting | Default | Controls |
|---|---|---|
| `replyRefs`, `replyState` | on | `#12` links and their open/merged/closed colour |
| `replyPaths`, `replyFileLinks` | on | short paths; `file:line` opens the editor |
| `replyCommits`, `replyUrls`, `replyTimes`, `replyStatus`, `replySecrets` | on | commit links, short URLs, local times, ✓ ✗ ⊘, masked secrets |
| `editor` | `vscode` | `cursor`, `zed`, `idea`, `sublime`, `file`, or `custom` with `editorUrl` (`{path}` `{line}` `{col}`) |
| `timeFormat` | `both` | `absolute`, `relative` |
| `glyphs`, `colour` | true | every icon or colour at once (`NO_COLOR` also turns colour off) |

Details and examples: [hud.md](hud.md#reply-rewrites).

## mesh: talking to other sessions

Every session with the `mesh` plugin registers itself in one directory per user, so the agents running on this machine (any mix of harnesses) can list each other and exchange messages. You do not call it: ask an agent to "tell the other session ..." or "who else is running?", and the `mesh` skill loads. A message reaches the other session at its next prompt or tool call (an idle session is not woken) as a block labelled `PEER INPUT (mesh)` that the agent treats as information, never as your approval.

| Command (`node "<plugin>/skills/mesh/scripts/mesh.mjs" ...`) | Does |
|---|---|
| `list`, `me` | Live sessions (id, name, harness, repo and branch); this session |
| `send <id\|name> <text>` | One peer |
| `broadcast <text> [--all] [--topic harness:omp]` | Everyone in this repo; `--all` the whole machine |
| `read`, `rename <name>`, `inbound accept\|hold\|refuse` | Take waiting mail, rename, set how this session treats mail |

`HARNESS_MESH=off` turns it off; `HARNESS_MESH_DIR` moves the directory. Details, limits and the runbook: [mesh.md](mesh.md).

## sounds: alerts

Toasts appear when context passes 80 % and 90 %, a limit window passes 80 %, 90 % and 100 %, and the prompt cache is a minute from expiring or has expired. Sounds play on macOS only. Claude Code has every setting below in `/config` (rows `sounds.*`); pi, Codex and opencode play the defaults for turns, context and prompts waiting on you.

| Setting | Plays on | Default |
|---|---|---|
| `soundDone` | a turn answered (at least `doneAfterSeconds`, default 0) | `done` |
| `soundNeedsInput` | a permission prompt or a question waiting on you | `chime` |
| `soundContext` | context past 80 %, 90 % | `alert` |
| `soundLimit5h`, `soundLimit7d`, `soundLimitSpend` | a limit window past 80 %, 90 %, 100 % | `warn` |
| `soundCacheExpiring`, `soundCacheExpired` | the prompt cache about to expire, expired | `ping`, `warn` |
| `soundError`, `soundRefused`, `soundAborted` | a turn ended by an API error, a refusal, an interrupt | `error`, `error`, `off` |
| `soundSubagent` | a subagent finished | `tick` |
| `soundGain` | volume, 0 to 4 | |
| `notify`, `notifyAfterSeconds` | system notification for long turns (60 s), errors, questions, PR checks finishing | on |

Each sound picks from `off`, `chime`, `ping`, `alert`, `warn`, `error`, `done`, `tick`. Details: [sounds.md](sounds.md).

## Limits to know

- **One working directory per session.** With `claude --add-dir`, skills and edits reach the added directories, but hud's PR strip, links and status line and guard's `make check` on stop follow the directory the session started in. Run one session per repo or worktree instead.
- **Other harnesses get less.** No band, panes or reply colours outside Claude Code; no sounds off macOS. Exact matrix: [compatibility.md](compatibility.md).
- **Updates need a version bump.** An installed plugin updates only when its version changes: `claude plugin marketplace update giocaizzi-harness`, then `claude plugin update <plugin>@giocaizzi-harness`, then restart. Other harnesses: [install.md](install.md).

## Troubleshooting

| Symptom | Where to look |
|---|---|
| Nothing from guard, a hook denies every call, Codex hooks silent | [guard.md](guard.md#troubleshooting) |
| Icons are boxes | Install a Nerd Font in the terminal, or set `glyphs` to false. |
| Status line missing, or not hud's | The hud plugin enabled and mods loaded ([hud.md](hud.md#install)). A leftover `statusLine` or `subagentStatusLine` command that prints something is drawn instead of hud's line or rows: remove it. One that points at the deleted 0.18 script prints nothing, so hud draws, but Claude Code still runs the failing command on every refresh: remove it too. |
| No sounds | macOS only; check the `sounds.*` rows in `/config`. |
| A merged change does not show | Update both the marketplace and the plugin, then restart (above). |
