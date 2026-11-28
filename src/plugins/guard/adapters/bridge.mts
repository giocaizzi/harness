// The guard for harnesses that load plugins in-process (opencode, pi) rather than running command hooks: each
// event is turned into the Claude-shaped payload the command hooks get and passed to the same handlers, so the
// rules behave alike everywhere. opencode.mjs and pi.mjs only map their harness's events onto these calls.

import { spawn } from "node:child_process";

import { cmdClass } from "../core/engine.mjs";
import { emit } from "../runtime/services/otel.mjs";
import { keepAwake } from "../runtime/services/awake.mjs";
import { fallbackDataDir } from "../runtime/services/data.mjs";
import { crashResult } from "../runtime/handlers/respond.mjs";
import { handle } from "../runtime/handlers/handle.mjs";
import {
  hostFacts,
  pythonManager,
  run,
} from "../runtime/services/host-facts.mjs";
import { canonicalHarnessName } from "../runtime/services/harnesses.mjs";
import { type SpawnSyncFn, lintFile } from "../runtime/services/lint.mjs";
import { createRegistrationCache } from "../runtime/services/registration-loader.mjs";
import type { RegistrationCache } from "../runtime/services/registration-loader.mjs";
import { gateFailClosed } from "../runtime/handlers/stop/result-gate.mjs";
import {
  stopCheck,
  stopReminder,
} from "../runtime/handlers/stop/stop-check.mjs";
import {
  recordAttrs,
  usageAttributes,
} from "../runtime/services/telemetry.mjs";
import type {
  GuardAskResultParams,
  GuardBridge,
  GuardDeps,
  GuardModelUsageParams,
  GuardPreToolResult,
  HookInput,
  HookOutputPayload,
  PermissionDecision,
} from "../runtime/types.mjs";

// Neither harness gives plugins a data dir; the same fallback as VS Code.
export const DATA_DIR = fallbackDataDir();

const launchDetached = (argv: readonly string[]): number | undefined => {
  const exe = argv[0];
  if (!exe) return undefined;
  const child = spawn(exe, argv.slice(1), {
    detached: true,
    stdio: "ignore",
    windowsHide: true,
  });
  child.on("error", () => {
    // ignored
  });
  child.unref();
  return child.pid;
};

// The bridge plus the lifecycle reminder, for the hosts that show it as a toast instead of a re-prompt.
export interface LifecycleGuard extends GuardBridge {
  // The branch lifecycle reminder for this session's cwd, once per branch and head, or null. Warn only: the host
  // shows it to the user and never sends it as a prompt. Also queues it as a note for the agent's next turn.
  lifecycle(params: { cwd?: string; sessionId?: string }): string | null;
}

export interface CreateGuardOptions {
  dataDir?: string;
  deps?: GuardDeps;
  harness: string;
  noAsk?: boolean;
}

// `harness` names it in telemetry; `noAsk` turns an ask into a deny where the harness cannot ask, unless
// `deps.nativeAsk(command, rule, input)` says the harness's own prompt covers it.
export function createGuard({
  harness,
  noAsk = false,
  dataDir = DATA_DIR,
  deps = {},
}: CreateGuardOptions): LifecycleGuard {
  const env = deps.env ?? process.env;
  const report =
    deps.report ??
    ((event: string, attrs: Record<string, unknown>) =>
      emit(env, event, attrs, fetch, canonicalHarnessName(harness)));
  // one per bridge: the parsed run manifest is reused while its file is unchanged
  const registrationCache = createRegistrationCache();
  const d: GuardDeps & {
    dataDir: string;
    env: NodeJS.ProcessEnv;
    harness: string;
    hostFacts: typeof hostFacts;
    noAsk: boolean;
    processId: number;
    pythonManager: typeof pythonManager;
    registrationCache: RegistrationCache;
    run: typeof run;
  } = {
    dataDir,
    harness,
    processId: process.pid,
    env,
    hostFacts,
    run,
    pythonManager,
    noAsk,
    registrationCache,
    emit: (event, attrs, cwd) =>
      emit(env, event, recordAttrs(attrs, cwd, harness, env)),
    // The harness's own usage, as the harness: neither exports telemetry itself.
    report,
    ...deps,
  };

  // The stop gate's options: the same cache, data dir and (tests only) trust probes as the tool hooks.
  const gateOpts = () => ({
    ...d.runVet,
    cache: registrationCache,
    dataDir: d.dataDir,
    inProcess: true,
  });

  const call = async (input: HookInput): Promise<HookOutputPayload> => {
    try {
      const out = await handle(input, d);
      const o = out.stdout ? (JSON.parse(out.stdout) as HookOutputPayload) : {};
      return {
        ...o.hookSpecificOutput,
        systemMessage: o.systemMessage,
      };
    } catch {
      // A crash lets the call through, except a tool call in a run, which is denied (as in the command hook).
      const o = JSON.parse(
        crashResult(input, d.env, harness).stdout ?? "{}",
      ) as { hookSpecificOutput?: object };
      return { ...o.hookSpecificOutput };
    }
  };

  return {
    // { decision: 'deny'|'ask'|undefined, reason, context, notice } for a tool call; `notice` is for the user. `tool` is the harness's tool name,
    // lower-cased; `input` its arguments (a shell call carries `command`).
    // `agentId`: a subagent's own id, whose reminders are its own while `sessionId` is the session it belongs to.
    async preTool({
      sessionId,
      agentId,
      cwd,
      tool,
      input,
    }: {
      agentId?: string;
      cwd?: string;
      input?: unknown;
      sessionId?: string;
      tool: string;
    }): Promise<GuardPreToolResult> {
      const o = await call({
        hook_event_name: "PreToolUse",
        session_id: sessionId,
        agent_id: agentId,
        cwd,
        tool_name: tool,
        tool_input: input,
      });
      const specific = o as {
        additionalContext?: string;
        permissionDecision?: PermissionDecision;
        permissionDecisionReason?: string;
      };
      return {
        decision: specific.permissionDecision,
        reason: specific.permissionDecisionReason,
        context: specific.additionalContext,
        notice: o.systemMessage,
      };
    },

    prompt: ({
      sessionId,
      agentId,
      cwd,
      prompt,
    }: {
      agentId?: string;
      cwd?: string;
      prompt: string;
      sessionId?: string;
    }): Promise<HookOutputPayload> =>
      call({
        hook_event_name: "UserPromptSubmit",
        session_id: sessionId,
        agent_id: agentId,
        cwd,
        prompt,
      }),

    // The session's start: one `guard.session` record with the installed plugin versions.
    sessionStart: ({
      sessionId,
      cwd,
      source,
    }: {
      cwd?: string;
      sessionId?: string;
      source?: string;
    }): Promise<HookOutputPayload> =>
      call({
        hook_event_name: "SessionStart",
        session_id: sessionId,
        cwd,
        source,
      }),

    sessionEnd: ({
      sessionId,
    }: {
      sessionId?: string;
    }): Promise<HookOutputPayload> =>
      call({
        hook_event_name: "SessionEnd",
        session_id: sessionId,
      }),

    // The answer to an ask the harness showed itself (pi's confirm): allow, deny, or unavailable with no UI.
    askResult: ({
      sessionId,
      cwd,
      tool,
      command,
      result,
      waitMs,
      via,
    }: GuardAskResultParams): Promise<void> =>
      Promise.resolve(
        d.emit?.(
          "guard.ask_result",
          {
            result,
            wait_ms: waitMs,
            via,
            tool,
            cmd_class: command ? cmdClass(null, command) : "tool",
            session_id: sessionId,
          },
          cwd,
        ),
      ).catch(() => {
        // ignored
      }),

    // Lint findings for an edit, or null.
    postTool({
      cwd,
      tool,
      input,
    }: {
      cwd?: string;
      input?: unknown;
      tool: string;
    }): string | null {
      try {
        const res = lintFile(
          { cwd, tool_name: tool, tool_input: input },
          d.spawnSync as SpawnSyncFn | undefined,
          undefined,
          d.env,
        );
        return res?.additionalContext ?? null;
      } catch {
        return null;
      }
    },

    // The reason to keep going (the run result gate or make check), or null. `active` is true when the last stop was already blocked.
    // Async: make runs detached, so the harness's event loop keeps going meanwhile.
    async stop({
      cwd,
      active,
      sessionId,
      agentId,
    }: {
      active?: boolean;
      agentId?: string;
      cwd?: string;
      sessionId?: string;
    }): Promise<string | null> {
      try {
        const out = await stopCheck(
          {
            cwd,
            stop_hook_active: active,
            session_id: sessionId,
            agent_id: agentId,
          },
          d.spawnSync as typeof import("../runtime/handlers/stop/runner.mjs").fingerprint extends (
            c: string,
            r: infer R,
          ) => unknown
            ? R
            : never,
          {
            gate: gateOpts(),
            // the host shows the reminder itself (`lifecycle`), never inside a stop answer
            reminder: false,
            report: (attrs) => {
              void d.emit?.("guard.stop", { ...attrs, cmd_class: "stop" }, cwd);
            },
          },
        );
        return out?.decision === "block" ? (out.reason ?? null) : null;
      } catch {
        // stopCheck reads process.env: a registered run's result gate, or a failed registration, keeps the stop blocked
        return gateFailClosed(
          process.env,
          { cwd, session_id: sessionId, agent_id: agentId },
          "internal error",
          gateOpts(),
        );
      }
    },

    lifecycle({
      cwd,
      sessionId,
    }: {
      cwd?: string;
      sessionId?: string;
    }): string | null {
      return stopReminder(
        { cwd, session_id: sessionId },
        {
          dataDir: d.dataDir,
          onReminder: (attrs) => {
            void d.emit?.("guard.reminder", { ...attrs, tool: "" }, cwd);
          },
        },
      );
    },

    // One model response: { sessionId, model, provider, tokens: { input, output, cacheRead, cacheWrite, reasoning }, costUsd }.
    // Named like Claude Code's api_request, so one query covers every harness. Never throws.
    usage({
      sessionId,
      cwd,
      model,
      provider,
      tokens = {},
      costUsd,
    }: GuardModelUsageParams): Promise<void> {
      return Promise.resolve(
        d.report?.(
          "api_request",
          usageAttributes({
            harness,
            cwd,
            env: d.env,
            sessionId,
            model,
            provider,
            inputTokens: tokens.input,
            outputTokens: tokens.output,
            cacheReadTokens: tokens.cacheRead,
            cacheCreationTokens: tokens.cacheWrite,
            reasoningTokens: tokens.reasoning,
            costUsd,
            costSource:
              costUsd !== undefined && Number.isFinite(costUsd)
                ? "reported"
                : undefined,
          }),
        ),
      ).catch(() => {
        // ignored
      });
    },

    // In-process: the harness is this process.
    awake(): unknown {
      try {
        return keepAwake({
          dataDir,
          start: process.pid,
          env: d.env,
          launch: d.launch ?? launchDetached,
        });
      } catch {
        return null;
      }
    },
  };
}
