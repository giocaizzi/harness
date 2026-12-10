# Observe Windows native events

**When:** Temporarily observe a small allowlist of Claude Code or GitHub Copilot CLI lifecycle hook events in a disposable Windows session. This is a local observation/test utility, not a watchdog, session controller, approval handler, fake-answer mechanism, or reliable prompt/idle detector.
**Preconditions:** Windows and Node.js 22 or later. Run from a checkout with the generated script present. A test launch is allowed only in an explicitly isolated, account-free environment with no provider credentials or real account available to that process. If the harness cannot be run that way, do not launch it.

## Steps

1. Prepare a new disposable configuration for one harness:

   ```powershell
   node scripts/observe-native-events.mjs prepare claude
   # or
   node scripts/observe-native-events.mjs prepare copilot
   ```

   Preparation creates a uniquely named directory under the Windows temporary directory, writes only its observation manifest, empty NDJSON file and per-session hook configuration, and prints their paths. It does not launch a CLI, access real user configuration or accounts, install anything, or auto-accept trust.

2. Keep the printed configuration scoped to one test session. For Claude Code, use the printed settings file with `claude --settings "<printed settings path>"`. For Copilot CLI, set the printed `COPILOT_HOME` value in the current PowerShell session only; the hook file is under that throwaway home at `hooks\hooks.json`. Do not copy either configuration into a real profile.

3. Before starting either CLI, independently confirm the process will have no account or provider credentials. Use only a documented, account-free test launch. Do not sign in, connect a provider, accept trust prompts automatically, or use real project/session data. If account-free operation is unavailable, stop after preparation and do not launch.

4. After a permitted test session, inspect only the local file at `<printed observation root>\observations.ndjson`. Remove the disposable root after the CLI has exited.

## What is recorded

Each accepted line contains only a locally generated observation ID, local sequence and timestamp, harness name, allowlisted event name, and (for notifications only) validated notification type/state when present. Raw input is discarded; prompts, messages, tool inputs or commands, paths, transcripts, credentials, raw session IDs, and raw errors are never written. There is no network or telemetry.

The configured events are Claude Code `SessionStart`, `UserPromptSubmit`, `Stop`, `SessionEnd`, `Notification`, and `PostToolUseFailure`, and Copilot CLI `sessionStart`, `userPromptSubmitted`, `agentStop`, `sessionEnd`, `notification`, and `errorOccurred`. Failure events contribute only their event name. Hooks have an outer timeout of at most three seconds; record input is capped at 64 KiB with a one-second deadline. Invalid, late, oversized, unsafe, or over-cap records are dropped with a short diagnostic that contains no payload. The NDJSON file is capped at 1 MiB. Hook commands emit no stdout verdict and return success when an observation is dropped, so they do not change harness decisions.

These are synthetic command-hook observations, not proof that the native UI or all lifecycle transitions were exercised. Claude Code's mod-only `session.state` busy/waiting/idle signal is not captured by command hooks. Copilot notification events such as `permission_prompt` and `elicitation_dialog` do not provide a matched close-ID contract here, and another hook can block `agentStop`. Neither event coverage nor these tests establish reliable all-prompt or idle-safe detection. There is no 60-second deadline, prompt-close inference, session stopping, approval, or fake answer.

The utility accepts only its generated temporary root and manifest, creates files exclusively, requests restrictive permissions where supported, and refuses symlink/reparse paths and multiply linked output files. These checks are conservative local safeguards, not an OS sandbox or strong protection from another process running as the same user.

## Verify

The repository's synthetic tests run without a harness or provider:

```powershell
node --test tests/native-event-observer.test.mjs
```

On Windows they exercise bounded stdin, generated configs, the actual generated hook commands with benign local input, output caps, and unsafe-path/privacy rejection. These tests invoke only the local observer script; they never start Claude Code, Copilot CLI, or a provider. Off Windows, the pure normalization tests run and the Windows-only child-process cases do not execute. A green synthetic test does not verify a native harness UI or live traces.

## Rollback

Exit the test CLI. If Copilot was prepared, clear `COPILOT_HOME` only in the PowerShell session used for the test:

```powershell
Remove-Item Env:COPILOT_HOME -ErrorAction SilentlyContinue
```

Then delete only the exact disposable observation root printed by `prepare`. Preparation changes no existing profile or global setting.

**Last verified:** 2026-12-09 by the repository's synthetic observer tests; native harness UI not verified.
