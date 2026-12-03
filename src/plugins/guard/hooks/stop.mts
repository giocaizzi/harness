// Stop hook (Claude Code and VS Code Stop, Copilot agentStop): run `make check-fast` (when the Makefile
// defines it; large repos keep the full suite for CI) or else `make check` before the agent stops, but only
// when the repo changed since the last green run, and the change is not docs only (core/docsonly.mjs, plus the repo's
// `.stop-check-ignore`). On failure, block the stop once and hand back the output
// tail; a second stop (stop_hook_active) always passes, so it cannot loop. No make, no Makefile or neither
// target: nothing to do. make runs detached from the terminal (stdin closed, its own session), so a recipe that
// reads /dev/tty fails at once instead of hanging the session.

import {
  StdinReadError,
  crashAnswer,
  type GateState,
  type StopCheckResult,
} from "../runtime/handlers/stop/make-check.mjs";
import { plainInput } from "../runtime/handlers/stop/result-gate.mjs";
import {
  stopCheck,
  stopReminder,
} from "../runtime/handlers/stop/stop-check.mjs";
import { defaultSyncRunner } from "../runtime/handlers/stop/runner.mjs";
import { detectHarnessName } from "../runtime/services/harnesses.mjs";
import { readStdin, STOP_DEADLINE_MS } from "../runtime/services/stdin.mjs";
import { isRecord } from "../runtime/types.mjs";
import {
  resolveAntigravityTranscriptPath,
  emitAntigravityUsage,
  recordAttrs,
  harnessName,
} from "../runtime/services/telemetry.mjs";
import { pluginDataDir } from "../runtime/services/data.mjs";
import { sessionStore } from "../runtime/services/session-store.mjs";
import { emit } from "../runtime/services/otel.mjs";
import { pathToFileURL } from "node:url";

interface AntigravityStopInput {
  conversationId?: string;
  cwd?: string;
  hook_event_name?: string;
  modelName?: string;
  session_id?: string;
  terminationReason?: unknown;
  transcriptPath?: string;
  transcript_path?: string;
  workspacePaths?: readonly string[];
}

// Copilot CLI's agentStop reads only `decision` and `reason`, so a warn-only `systemMessage` (the branch lifecycle
// reminder, a deferred make check) would never show. A progress line does: Copilot strips each stdout line that is one
// JSON object with `"type": "progress"`, shows it in the timeline, and parses the rest as the answer (hooks reference,
// "Progress messages"). One line (JSON.stringify escapes the message's newlines), before the answer (#418, #416).
export const copilotProgress = (out: StopCheckResult): string =>
  out.systemMessage
    ? `${JSON.stringify({ type: "progress", message: out.systemMessage })}\n`
    : "";

export async function run(): Promise<void> {
  const flagHarness = process.argv
    .find((a) => a.startsWith("--harness="))
    ?.slice(10);
  const activeHarness =
    flagHarness ?? detectHarnessName(process.argv, process.env);
  const reminderOnly = process.argv.includes("--reminder-only");
  let input: AntigravityStopInput = {};
  const isAntigravity = (): boolean =>
    activeHarness === "antigravity" || input.terminationReason !== undefined;
  // Stdout carries one JSON object, written at most once, in the shape each harness reads.
  let written = false;
  const writeOut = (out: StopCheckResult | null): void => {
    if (!out || written) return;
    written = true;
    if (isAntigravity()) {
      process.stdout.write(
        JSON.stringify(
          out.decision === "block"
            ? { decision: "continue", reason: out.reason }
            : {},
        ),
      );
    } else if (activeHarness === "codex" && out.decision) {
      process.stdout.write(
        JSON.stringify({
          decision: out.decision,
          reason: out.reason,
          systemMessage: out.systemMessage,
        }),
      );
    } else {
      process.stdout.write(
        (activeHarness === "copilot" ? copilotProgress(out) : "") +
          JSON.stringify(out),
      );
    }
  };
  // A crash outside the try below (an uncaught exception or rejection) answers like an internal error: a block when
  // the gate never fails open, nothing otherwise, and always exit 0. Once the gate answered, a crash in the usage or
  // telemetry steps changes nothing: a passed result stays passed.
  let crashed = false;
  let answered = false;
  const gateState: GateState = { done: false, reason: null };
  const failClosedOnCrash = (): void => {
    if (crashed) process.exit(0);
    crashed = true;
    try {
      if (!answered) writeOut(crashAnswer(gateState, process.env, input));
    } catch {
      // never exit non-zero by accident
    }
    try {
      process.stdout.write("", () => {
        process.exit(0);
      });
    } catch {
      process.exit(0);
    }
  };
  process.on("uncaughtException", failClosedOnCrash);
  process.on("unhandledRejection", failClosedOnCrash);
  try {
    const read = await readStdin(process.stdin, {
      deadlineMs: STOP_DEADLINE_MS,
    });
    if (!read.ok) throw new StdinReadError(read.why);
    const payload: unknown = JSON.parse(read.text || "{}");
    input = plainInput(payload);
    const agentType =
      isRecord(payload) && typeof payload.agent_type === "string"
        ? payload.agent_type
        : undefined;
    if (input.terminationReason !== undefined && !input.hook_event_name) {
      input.hook_event_name = "Stop";
    }
    if (input.conversationId && !input.session_id) {
      input.session_id = input.conversationId;
    }
    const firstWorkspace = input.workspacePaths?.[0];
    if (firstWorkspace && !input.cwd) {
      input.cwd = firstWorkspace;
    }

    const events: Record<string, unknown>[] = [];
    const reminders: Record<string, unknown>[] = [];
    const onReminder = (attrs: Record<string, unknown>): void => {
      reminders.push(attrs);
    };
    let out: StopCheckResult | null;
    if (reminderOnly) {
      // SubagentStop: no gate and no make check, only the reminder (for a driver or escalate subagent)
      // (a payload without agent_type cannot be told from a worker's: no reminder)
      const message = agentType
        ? stopReminder(input, { agentType, onReminder })
        : null;
      out = message ? { systemMessage: message } : null;
    } else {
      out = await stopCheck(input, defaultSyncRunner, {
        report: (attrs) => events.push(attrs),
        onGate: (reason) => {
          gateState.done = true;
          gateState.reason = reason;
        },
        reminder: { onReminder },
      });
    }

    // written before the usage and telemetry steps, so a failure there cannot lose a block or deny a passed result
    writeOut(out);
    answered = true;

    try {
      const transcriptPath = isAntigravity()
        ? resolveAntigravityTranscriptPath({
            conversationId: input.conversationId,
            transcriptPath: input.transcriptPath,
            transcript_path: input.transcript_path,
          })
        : undefined;
      if (transcriptPath) {
        const dataDir = pluginDataDir();
        const store = sessionStore(dataDir, input.session_id);
        const state = store.load();
        const newStep = await emitAntigravityUsage(
          transcriptPath,
          input.conversationId ?? input.session_id,
          input.modelName,
          state.lastTranscriptStep,
          input.cwd,
          process.env,
        );
        if (newStep !== undefined && newStep !== state.lastTranscriptStep) {
          state.lastTranscriptStep = newStep;
          store.save(state);
        }
      }
    } catch {
      // telemetry only
    }

    try {
      for (const attrs of reminders) {
        await emit(
          process.env,
          "guard.reminder",
          recordAttrs(
            { ...attrs, tool: "" },
            input.cwd ?? process.cwd(),
            harnessName(process.argv, process.env),
          ),
        );
      }
      for (const event of events) {
        await emit(
          process.env,
          "guard.stop",
          recordAttrs(
            { ...event, cmd_class: "stop", session_id: input.session_id },
            input.cwd ?? process.cwd(),
            harnessName(process.argv, process.env),
          ),
        );
      }
    } catch {
      // telemetry only
    }
  } catch (e: unknown) {
    // unreadable payload or an internal error in the gate: let the agent stop, unless a run is identified, in which
    // case the stop stays blocked
    try {
      if (!answered) {
        const why =
          e instanceof StdinReadError
            ? `could not read the hook input (${e.message})`
            : "internal error";
        writeOut(crashAnswer(gateState, process.env, input, why));
      }
    } catch {
      // never exit non-zero by accident
    }
  }
  // Exits once the answer is flushed (stdout to a pipe may be async), so idle handles cannot hold the hook open. The
  // checker runs in a child process killed on timeout, so even one blocked in a system call cannot.
  await new Promise<void>((done) => {
    process.stdout.write("", () => {
      done();
    });
  });
  process.exit(0);
}

export const main = run;

const entryArg = process.argv[1];
if (entryArg && import.meta.url === pathToFileURL(entryArg).href) {
  await run();
}
