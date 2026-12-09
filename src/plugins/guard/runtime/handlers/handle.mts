import {
  sessionStore,
  type SessionStoreInstance,
  type StoredSessionState,
} from "../services/session-store.mjs";
import {
  fire,
  lifecycleOf,
  note,
  preToolUse,
  togglesOf,
  type GuardDeps,
  type HandleResult,
} from "./respond.mjs";
import {
  asTaskInput,
  bareSkill,
  knownSkills,
  readerArgs,
  skillsRead,
  taskCommand,
} from "./payload.mjs";
import { onShell } from "./on-shell.mjs";
import { onEdit } from "./on-edit.mjs";
import { onSpawn } from "./on-spawn.mjs";
import { onStale } from "./on-stale.mjs";
import { type HookInput, type HandleDeps, isRecord } from "../types.mjs";
import { installedVersions } from "../services/stale.mjs";
import { runContext, denyReason } from "../services/run-context.mjs";
import { sessionAttrs } from "../../core/registration.mjs";
import {
  isReadTool,
  isShellTool,
  isEditTool,
  isTaskTool,
} from "../services/harnesses.mjs";
import { appendDecision, commandHash } from "../services/telemetry.mjs";
import { rules } from "../../core/rules.mjs";
import { PRE_TOOL_DEADLINE_MS } from "../services/stdin.mjs";

interface ToolCallShape {
  args?: Record<string, unknown>;
  name?: string;
}

export interface ExtendedHookInput extends HookInput {
  conversationId?: string;
  modelName?: string;
  parent_agent_id?: string;
  permission_mode?: string;
  toolCall?: ToolCallShape;
  transcriptPath?: string;
  transcript_path?: string;
  workspacePaths?: readonly string[];
}

export function handleSessionEnd(store: SessionStoreInstance): HandleResult {
  store.sweep();
  return {};
}

export function handleSessionStart(
  input: ExtendedHookInput,
  deps: GuardDeps,
  session: string | undefined,
  state: StoredSessionState,
): HandleResult {
  if (!state.announced) {
    try {
      const { self, installed } = installedVersions(deps.pluginRoot, input.cwd);
      if (self.versioned && self.version) installed[self.name] = self.version;
      const start = runContext(deps.env ?? {}, {
        dataDir: deps.dataDir,
        sessionId: session,
        cache: deps.registrationCache,
        vet: deps.runVet,
      });
      const registered = start.state === "registered" ? start : null;
      const attrs = Object.fromEntries(
        Object.entries(installed).map(([p, v]) => [
          `plugin_version_${p.replace(/[^a-z0-9]/g, "_")}`,
          v,
        ]),
      );
      fire(
        deps,
        "guard.session",
        {
          session_id: input.session_id,
          source: input.source,
          ...attrs,
          ...sessionAttrs(registered),
        },
        input.cwd,
      );
      state.announced = true;
      // The daily repo sweep (github-pull-requests, Branch lifecycle): detached, never throws, off with GUARD_LIFECYCLE=off.
      if (
        togglesOf(deps, { state: "none" }).lifecycle &&
        deps.pluginRoot &&
        typeof input.cwd === "string"
      ) {
        try {
          lifecycleOf(deps).startSessionSweep({
            cwd: input.cwd,
            env: deps.env ?? {},
            pluginRoot: deps.pluginRoot,
            registered: registered !== null,
          });
        } catch {
          // the sweep is a nicety
        }
      }
    } catch {
      // a missing record changes nothing
    }
  }
  return {};
}

export function handleUserPromptSubmit(
  input: ExtendedHookInput,
  state: StoredSessionState,
): HandleResult {
  const m = /^\s*(?:\/(?:skill:)?|\$)([\w:-]+)/.exec(input.prompt ?? "");
  if (m?.[1]) state.loaded.push(m[1]);
  return {};
}

export async function handlePreToolUse(
  input: ExtendedHookInput,
  deps: HandleDeps,
  session: string | undefined,
  state: StoredSessionState,
): Promise<HandleResult> {
  const tool = (input.tool_name ?? "").toLowerCase();
  const t = isRecord(input.tool_input) ? input.tool_input : {};

  if (isReadTool(tool)) {
    const readPath =
      typeof t.file_path === "string"
        ? t.file_path
        : typeof t.path === "string"
          ? t.path
          : typeof t.filePath === "string"
            ? t.filePath
            : typeof t.Path === "string"
              ? t.Path
              : "";
    state.loaded.push(...skillsRead([readPath]));
  } else if (isShellTool(tool)) {
    state.loaded.push(
      ...skillsRead(readerArgs(typeof t.command === "string" ? t.command : "")),
    );
  }

  const ctx = runContext(deps.env ?? {}, {
    dataDir: deps.dataDir,
    sessionId: session,
    cache: deps.registrationCache,
    vet: deps.runVet,
  });

  let out: HandleResult = {};

  if (ctx.state === "deny") {
    // A run whose registration failed: every tool call guard sees is denied.
    const cmd =
      isShellTool(tool) && typeof t.command === "string" ? t.command : null;
    appendDecision(deps.env, {
      decision: "deny",
      rule: ctx.rule,
      ...(cmd === null ? {} : { cmd_hash: commandHash(cmd) }),
    });
    fire(
      deps,
      "guard.decision",
      {
        rule: ctx.rule,
        action: "deny",
        cmd_class: ctx.rule,
        tool: input.tool_name ?? "",
        session_id: input.session_id,
        tool_use_id: input.tool_use_id,
      },
      input.cwd,
    );
    out = preToolUse("deny", denyReason(ctx, "tool"), deps.harness);
  } else if (
    tool === "skill" &&
    (typeof t.skill === "string" || typeof t.name === "string")
  ) {
    state.loaded.push(
      typeof t.skill === "string"
        ? t.skill
        : typeof t.name === "string"
          ? t.name
          : "",
    );
  } else if (isShellTool(tool)) {
    out = await onShell(input, state, deps, ctx);
  } else if (isEditTool(tool)) {
    out = onEdit(input, state, deps, ctx);
  } else if (rules.routing.tools.includes(tool)) {
    out = onSpawn(input, state, deps, ctx);
  } else if (isTaskTool(tool)) {
    const taskInput = asTaskInput(input.tool_input);
    const command = taskCommand(tool, taskInput, input.cwd);
    if (command) {
      out = await onShell(
        { ...input, tool_input: { command } },
        state,
        deps,
        ctx,
      );
    } else if (tool === "run_task") {
      out = note(
        `The guard could not read the command of task "${taskInput.id ?? ""}" in .vscode/tasks.json, so it did not check it. If it deletes, force-pushes or reads secrets, confirm with the user first.`,
      );
    }
  }

  try {
    out = onStale(input, state, deps, out, ctx, session);
  } catch {
    // the note is a nicety: a decision already made stands
  }

  return out;
}

export async function handle(
  input: ExtendedHookInput,
  deps: HandleDeps,
): Promise<HandleResult> {
  if (input.toolCall) {
    deps = { ...deps, harness: deps.harness ?? "antigravity" };
    input.session_id ??= input.conversationId;
    input.cwd ??= input.workspacePaths?.[0];
    input.tool_name ??= input.toolCall.name;
    const args = input.toolCall.args;
    input.tool_input ??= {
      command: args?.CommandLine ?? args?.command,
      path: args?.Path ?? args?.path,
      file_path: args?.Path ?? args?.file_path,
      filePath: args?.Path ?? args?.filePath,
      ...args,
    };
    input.hook_event_name ??= "PreToolUse";
  }

  if (input.hook_event_name === "PreToolUse") {
    const deadlineAt = deps.deadlineAt ?? Date.now() + PRE_TOOL_DEADLINE_MS;
    deps = {
      ...deps,
      deadlineAt,
      signal:
        deps.signal ??
        AbortSignal.timeout(Math.max(0, deadlineAt - Date.now())),
    };
  }

  const session =
    input.agent_id && input.parent_agent_id
      ? input.parent_agent_id
      : input.session_id;
  const store = sessionStore(
    deps.dataDir,
    session,
    input.agent_id,
    deps.processId ?? process.ppid,
  );
  const state: StoredSessionState = {
    ...store.load(),
  };

  const loadedBefore = [...state.loaded];
  const event = input.hook_event_name;

  if (event === "SessionEnd") {
    return handleSessionEnd(store);
  }

  let out: HandleResult = {};
  if (event === "SessionStart") {
    out = handleSessionStart(input, deps, session, state);
  } else if (event === "UserPromptSubmit") {
    out = handleUserPromptSubmit(input, state);
  } else if (event === "PreToolUse") {
    out = await handlePreToolUse(input, deps, session, state);
  }

  state.loaded = state.loaded.map(bareSkill);
  const before = new Set(loadedBefore.map(bareSkill));
  const known = deps.knownSkills ?? knownSkills();

  for (const skill of new Set(state.loaded)) {
    const name = skill.split(":").pop() ?? skill;
    if (
      !before.has(skill) &&
      (event !== "UserPromptSubmit" || known.has(name))
    ) {
      fire(
        deps,
        "guard.skill",
        {
          skill: name,
          cmd_class: "skill",
          via: event === "UserPromptSubmit" ? "prompt" : "tool",
          session_id: input.session_id,
        },
        input.cwd,
      );
    }
  }

  state.loaded = [...new Set(state.loaded)];
  try {
    store.save(state);
  } catch {
    // unwritable data dir: the decision still stands, a reminder may repeat
  }
  return out;
}
