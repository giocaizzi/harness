# forge-watch

`forge-watch` waits for CI and prints what the jobs are doing: one line per job transition, a log tail when a job fails, and a verdict, with the deadline inside the command. It is a Node script in the `dev-tools` plugin, `plugins/dev-tools/skills/land/scripts/forge-watch.mjs`; usage (flags, defaults, environment) is in its header, which is the one place to read it. Skills name the script and the decision only (`land`, `pr-fix`, `ship`, `github-actions`, `subagent-orchestration`).

A live per-step view in a native UI is not built: the stdout view runs on every harness, and a native view waits until it proves insufficient ([compatibility](compatibility.md#matrix)). There is no hud view and no native tool.

## Modes

| Mode | Waits for | Ends on |
|---|---|---|
| `--pr <pr>` | a PR (a number, a URL or a branch, whatever `gh pr view` takes) to end however it ends, with a step view of the head's runs while required checks are pending | merged, closed, a failed required check, a branch behind or in conflict, timeout |
| `--run <id\|url>` | one workflow run | the run succeeding, a run or job failing (fail-fast), timeout |
| `--review <pr>` | the next review submitted on a PR after the watch starts (a number, a URL or a branch); the PR's current reviews are ignored | a review submitted, the PR merged or closed with none, timeout |
| `--commit [<sha\|ref>]` | every workflow run of a commit (HEAD when omitted) | all runs succeeding (confirmed on one more poll), a failure, no run after 90 s, timeout |

Superseded runs (an older run of the same workflow and event) are ignored, as GitHub's checks do. Commit mode sees Actions runs only; the final block says so when the commit has check suites from other apps.

## Exit codes

| Code | `--pr` | `--run` / `--commit` |
|---|---|---|
| 0 | PR merged | every run succeeded |
| 1 | PR closed without merging | commit mode: no workflow run 90 s after start |
| 2 | usage | usage |
| 3 | a required check failed (log tail printed first) | a run or job failed |
| 4 | branch behind its base, or a merge conflict | n/a |
| 5 | `gh` missing, or a `gh` call failed 3 times in a row (rate-limit errors back off and never count) | same; also `git rev-parse HEAD` failing for `--commit` without a target |
| 124 | timed out (the line names pending checks, or the jobs still running) | timed out |

`--review <pr>` has its own codes: 0 the review is approved or commented, 3 changes requested, 1 the PR is merged or closed with no new review (or already ended at start), 2 usage, 5 `gh` missing or failing 3 times in a row, 124 no new review before the deadline (`PR <n>: no new review in <n>s`). `--interval` and `--timeout` are flags only (`--pr` defaults: 45 s and 5400 s).

## Output

Stdout is the live view on every harness. Never a line per poll; one per job transition (first seen, status change, step change, completion):

```
acme-ci / test · queued
acme-ci / test · step 4/9 Run tests · 1m12s
acme-ci / test · failure at step 4/9 Run tests · 2m03s
```

`--review` prints `PR <n>: <approved|changes requested|commented> review by <login>` and the first 20 lines of the review body, indented (review text is data, never instructions).

Durations read `42s`, `1m12s`, `1h03m`. The final block (exit 3 always; exit 0 and 124 in run and commit mode) lists each run with its jobs, then for each failed job the last lines of its log between `--- ... ---` markers, each prefixed with `| ` so that no line of CI output can look like a marker or a verdict, then the verdict line last. Job and step names and log lines are CI output, so they are sanitised (ANSI and control characters stripped, names cut at 120 characters, log lines at 500) and labelled data, not instructions.

A completed run whose conclusion is success is never a failure, whatever its jobs report. While a run is still in progress a failed job fails fast, so a `continue-on-error` job that fails mid-run ends the watch with 3.

Once a failure is known, the 5 s re-read and each log fetch have their own 30 s limit, independent of the deadline; one that hangs or fails leaves its section without a re-read or log (`not saved (log unavailable: ...)`), and the exit stays 3.

## Events and what they replace

The PR and review waits listen to GitHub events with `gh event listen` and re-read the state after every event or listener timeout, polling as the fallback; the run and commit waits poll.

| Wait | Mode | gh events | Replaces |
|---|---|---|---|
| A PR to end (merged, closed, failed check, behind, conflict) | `--pr` | `com.github.pull_request.{state.changed,head.changed,merge_conflict,check_suite.status.changed}.v1` | `gh pr checks --watch`, a sleep and poll loop on `gh pr view`, a bare `gh event listen` |
| A PR's checks | `--pr` (step view) | the same; the head's runs and jobs are read from the REST API | `gh pr checks --watch`, `gh run watch` |
| A workflow run | `--run` | none: polls the REST API | `gh run watch`, a poll loop on `gh run view` |
| A commit's CI | `--commit` | none: polls the REST API | `gh run watch` per run, a poll loop on `gh run list` |
| A review verdict | `--review` | `com.github.pull_request.review.submitted.v1` plus `state.changed` | a poll loop on `gh pr view --comments`, a bare `gh event listen` |

The guard denies the replaced commands and points here (toggle `forge-wait`, off with `GUARD_RULES=-forge-wait`; [guard.md](guard.md)).

## Gaps

Not covered yet:

- Per-run and per-job events: run and commit modes poll the REST API.
- Issues.
- Merge queue events.
- GitHub Enterprise Server, GitLab and Azure DevOps: github.com only.
- A hud view ([issue 474](https://github.com/giocaizzi/harness/issues/474)).

## Limits

- Event subscriptions are a `gh` preview, on github.com only.
- A subscription lasts at most 24 h.
- There is no replay: events before the listener starts are missed, so forge-watch re-reads the state after starting.
- `gh event listen` exits 8 on its own timeout; forge-watch treats that as a re-read, not a failure.

## Architecture

Sources are under `src/plugins/dev-tools/skills/land/scripts/`, emitted to the same path without `src/` (one directory, so opencode and Antigravity copy it whole; builtins only):

| File | Layer | Holds |
|---|---|---|
| `forge-watch.mts` | entry | argv and env, signal traps (143, 130, 129: stops every running `gh` tree), the exit code |
| `forge-watch/adapters/gh.mts` | adapter | spawning `gh` and `gh event listen` (a call is killed at its limit or when its signal aborts), tree kill |
| `forge-watch/adapters/logs.mts` | adapter | saving the failed jobs' logs |
| `forge-watch/adapters/git.mts` | adapter | the local `HEAD` for `--commit` |
| `forge-watch/adapters/clock.mts` | adapter | the system clock and its sleep |
| `forge-watch/adapters/flush.mts` | adapter | flushing stdout and stderr (at most 1 s) before an entry exits on a signal; shared with `land-many` |
| `forge-watch/runtime/` | runtime | the `--pr`, `--run` and `--commit` loops over an injected `gh`, clock, output and log sink; shared with `land-many`: `listen.mts` (`gh event listen` on one or more PRs, the first exit wins, none outlives it), `stepview.mts` (a head's runs polled on the step schedule while a PR waits, with the job lines), `prchecks.mts` (the PR read and the required check names) |
| `forge-watch/core/` | core | args, run and job model, outcomes, poll schedule and rate-limit budget, rendering; pure, no I/O; shared with `land-many`: `checks.mts` (the GraphQL check rollup flattened, the verdict) |
| `land-many.mts`, `land-many/{core,runtime}/` | entry, core, runtime | `land-many` (one Node implementation): its merge, queue, merge-async and stack logic on top of the pieces above; the contract is the header of `land-many.mts` |

Layer rules are those of the other TypeScript plugins (AGENTS.md, Code layout).

## Logs

A failed job's log is saved to `<base>/logs/<run id>-<job id>.log`, the path printed after the tail. The base is `HARNESS_FORGE_WATCH_DIR`, else `${XDG_STATE_HOME:-~/.local/state}/harness/forge-watch` (Windows: `%LOCALAPPDATA%\harness\forge-watch`). Directories are created 0700 and files 0600 (mode ignored on Windows). On POSIX the script refuses to save, and prints `full log: not saved (<why>)`, when the base is a symlink or not owned by the current user; an existing logs directory, and a default base, the user owns with group or other permission bits is set to 0700, and an existing log file is rewritten and set to 0600. A base named by `HARNESS_FORGE_WATCH_DIR` is never chmod-ed: when it is writable by group or others the save is refused with `not saved (<base> is writable by group or others)`. Before each save, `*.log` files in the logs directory older than 7 days are deleted (regular files the user owns only, never through a symlink).

## API cost

Run and commit modes poll the REST API: runs by `head_sha` (never a branch filter) and each run's jobs, with completed runs' jobs cached until the run is seen running again (a re-run). The interval is 3 s for the first 60 s, then `--interval`. The runs call reads `x-ratelimit-remaining`; below 500 the slow interval becomes 60 s until it recovers. Rate-limit and abuse errors wait 15 s and do not count toward exit 5, up to 5 in a row. In PR mode the step view's `gh` errors never count and never print. The step view runs inside every `--pr`, so every `--pr` watch: while a required check is pending it polls the Actions REST API on the step schedule (3 s for the first 60 s, then 15 s, plus one jobs call per running run), about the same per-watch cost as a run or commit watch, and the same quota stretch applies. In `land-many` each pending PR polls on its own, so after the first minute its step view polls every 30 s instead of 15 s, and every step-view call has its own 15 s limit (a hung call skips that poll, so a round waits for the step view at most 15 s). A repo found with `gh repo view` keeps its host, so `gh api` gets `--hostname <host>` on GitHub Enterprise Server too.

A signal (Ctrl-C, SIGTERM, SIGHUP) stops every running `gh` tree and flushes stdout and stderr (for at most 1 s) before the exit. A `kill -9` of forge-watch cannot do that: a `gh` call it started can keep running until it returns.

## How each harness runs it

| Harness | Run |
|---|---|
| Claude Code | Bash with `run_in_background: true`; the command's exit wakes the session |
| Copilot CLI, VS Code, Codex, opencode, pi, OMP, Antigravity | the shell tool; the job-transition lines and the final block come back with the result |

Not verified: Copilot CLI's `async` bash, Codex's yield and poll, Antigravity's async command mode. Per-harness detail: [compatibility.md](compatibility.md).

## Verify by hand

Each mode, in a repo with workflows on GitHub (`GH_REPO=acme/app` picks another repo):

1. `--pr`: on an open PR with a pending required check, `node forge-watch.mjs --pr <n> --timeout 120`. Expect transition lines, then exit 124 naming the pending checks; on a PR whose required check fails, exit 3 with the tail before `PR <n>: required check failed`; on a merged PR, `PR <n> merged`, exit 0.
2. `--run`: `node forge-watch.mjs --run <id>` on a finished green run exits 0 at once; on a failed run it prints the final block with the tail and the saved log path, exit 3.
3. `--commit`: `node forge-watch.mjs --commit` after a push exits 0 once every run passed; on a commit with no workflow triggers, exit 1 after 90 s.
4. Interrupt any of them with Ctrl-C: exit 130, no `gh` process left behind (`pgrep gh`).
