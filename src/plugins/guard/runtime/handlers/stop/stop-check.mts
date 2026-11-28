import {
  makeCheck,
  type StopCheckOptions,
  type StopCheckResult,
} from "./make-check.mjs";
import { isSubagentStop, plainInput, resultGate } from "./result-gate.mjs";
import { defaultSyncRunner, type SyncRunner } from "./runner.mjs";
import type { ReminderOptions } from "../../services/lifecycle.mjs";
import {
  lifecycleReminder,
  queueAgentNote,
} from "../../services/lifecycle.mjs";
import { type HookInput } from "../../types.mjs";
import { pluginDataDir } from "../../services/data.mjs";
import { sessionStore } from "../../services/session-store.mjs";

export interface StopReminderOptions {
  // The subagent's type (SubagentStop); only driver and escalate are reminded.
  agentType?: string;
  dataDir?: string;
  lookup?: (
    cwd: string,
    env: NodeJS.ProcessEnv,
    opts: ReminderOptions,
  ) => ReturnType<typeof lifecycleReminder>;
  // Called with the telemetry attributes of a reminder that is shown.
  onReminder?: (attrs: Record<string, unknown>) => void;
}

// The branch lifecycle reminder to show, once per session per branch and head, or null. It also queues the same text
// as a note for the agent's next turn. Warn only and fail open: any error is no reminder.
export function stopReminder(
  input: HookInput,
  opts: StopReminderOptions = {},
): string | null {
  try {
    const cwd = input.cwd ?? process.cwd();
    const found = (opts.lookup ?? lifecycleReminder)(
      cwd,
      process.env,
      opts.agentType ? { agentType: opts.agentType } : {},
    );
    if (!found) return null;
    const dataDir = opts.dataDir ?? pluginDataDir();
    const mark = `lifecycle:${found.key}`;
    const store = sessionStore(dataDir, input.session_id);
    const state = store.load();
    if (state.reminded.includes(mark)) return null;
    state.reminded.push(mark);
    store.save(state);
    opts.onReminder?.({
      rule: "branch-lifecycle",
      cmd_class: "hint",
      session_id: input.session_id,
    });
    if (input.session_id) {
      queueAgentNote(dataDir, input.session_id, found.message);
    }
    return found.message;
  } catch {
    return null;
  }
}

// The answer with the reminder as its systemMessage (after an existing one); never touches the decision.
function withReminder(
  answer: StopCheckResult | null,
  input: HookInput,
  opts: StopCheckOptions,
): StopCheckResult | null {
  if (opts.reminder === false || answer?.decision === "block") return answer;
  if (isSubagentStop(plainInput(input))) return answer;
  const message = stopReminder(input, opts.reminder ?? {});
  if (!message) return answer;
  return {
    ...answer,
    systemMessage: answer?.systemMessage
      ? `${answer.systemMessage}\n${message}`
      : message,
  };
}

export async function stopCheck(
  input: HookInput,
  run: SyncRunner = defaultSyncRunner,
  opts: StopCheckOptions = {},
): Promise<StopCheckResult | null> {
  const gate = await resultGate(
    input,
    run,
    process.env,
    opts.report,
    opts.gate,
  );
  try {
    opts.onGate?.(gate);
  } catch {
    // a bookkeeping callback never changes the answer
  }
  let check: StopCheckResult | null = null;
  try {
    check = await makeCheck(input, run, opts);
  } catch {
    // a failing make check never denies a stop (a gate block or a result that passed): it fails open
    check = null;
  }
  if (!gate) return withReminder(check, input, opts);
  const reason =
    check?.decision === "block" ? `${gate}\n\n${check.reason ?? ""}` : gate;
  return {
    ...(check?.systemMessage ? { systemMessage: check.systemMessage } : {}),
    decision: "block",
    reason,
    hookSpecificOutput: { hookEventName: "Stop", decision: "block", reason },
  };
}
