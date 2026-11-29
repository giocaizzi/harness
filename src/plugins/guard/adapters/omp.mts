// Oh My Pi (OMP) extension: the guard's rules on OMP's native extension events. OMP loads the factory from the
// plugin's package.json (`omp.extensions`), once per session and once per child, so all state lives in the factory.
//
// Boundary: this gates what OMP dispatches as a tool call (`bash`, `read`, and the tools that write files: `edit`,
// `write`, `ast_edit`, `tts` and a writing `lsp` action; the same tools called from `eval` as `tool.<name>(...)`).
// Requires tools.commands=false: OMP 19.2.1's Bash-mounted staged-action helpers bypass the extension wrapper.
// Plain eval sh() and arbitrary JS or Python process and filesystem calls are not tool calls, so no extension sees
// them: the guard does not sandbox eval.

import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { createGuard } from "./bridge.mjs";
import {
  astEditTargets,
  editTargets,
  writeTargets,
  type HostScope,
  type Targets,
} from "./omp-targets.mjs";
import type { GuardDeps } from "../runtime/types.mjs";

export interface OmpAgentInfo {
  id: string;
  kind: string;
  name?: string;
}

export interface OmpConfirmOptions {
  onTimeout?: () => void;
  signal?: AbortSignal;
  timeout?: number;
}

export interface OmpContext {
  agent?: OmpAgentInfo;
  cwd: string;
  hasUI?: boolean;
  sessionManager?: {
    getArtifactsDir?: () => string | null | undefined;
    getSessionId?: () => string;
  };
  ui: {
    confirm: (
      title: string,
      message?: string,
      options?: OmpConfirmOptions,
    ) => Promise<boolean | undefined>;
    notify: (message: string, level?: string) => void;
  };
}

export interface OmpToolCallEvent {
  input?: Record<string, unknown>;
  parentToolCallId?: string;
  toolCallId: string;
  toolName: string;
}

export interface OmpToolResultEvent extends OmpToolCallEvent {
  details?: unknown;
  isError?: boolean;
}

export interface OmpInputEvent {
  text?: string;
}

export interface OmpSessionStopEvent {
  session_id?: string;
  signal?: AbortSignal;
  stop_hook_active?: boolean;
}

export interface OmpToolCallResult {
  additionalContext?: string;
  block?: boolean;
  reason?: string;
}

// OMP's uncapped stop answer: a `continue` answer stops after eight continuations, a block never does.
export interface OmpSessionStopResult {
  decision: "block";
  reason: string;
}

export interface OmpApi {
  on(
    event: "input",
    handler: (e: OmpInputEvent, ctx: OmpContext) => Promise<undefined>,
  ): void;
  on(
    event: "session_shutdown" | "session_start",
    handler: (e: unknown, ctx: OmpContext) => Promise<void>,
  ): void;
  on(
    event: "session_stop",
    handler: (
      e: OmpSessionStopEvent,
      ctx: OmpContext,
    ) => Promise<OmpSessionStopResult | undefined>,
  ): void;
  on(
    event: "tool_call",
    handler: (
      e: OmpToolCallEvent,
      ctx: OmpContext,
    ) => Promise<OmpToolCallResult | undefined>,
  ): void;
  on(
    event: "tool_result",
    handler: (
      e: OmpToolResultEvent,
      ctx: OmpContext,
    ) => Promise<{ additionalContext: string } | undefined>,
  ): void;
}

const record = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" ? (v as Record<string, unknown>) : {};

// One field of a host-built value (a gate-only input, a result's `details`), or undefined.
const field = (v: unknown, key: string): unknown =>
  v && typeof v === "object" ? Reflect.get(v, key) : undefined;

const strings = (v: unknown): string[] =>
  (Array.isArray(v) ? (v as unknown[]) : [v]).filter(
    (p): p is string => typeof p === "string" && p.length > 0,
  );

// An lsp action that changes files: a rename (applied unless `apply: false`), a file rename, an applied code action,
// or a raw request (the server may answer it with a workspace edit OMP applies). Which files change is the
// server's answer, so the target set is never complete before the call.
const lspWrites = (t: Record<string, unknown>): boolean => {
  const action = typeof t.action === "string" ? t.action.toLowerCase() : "";
  if (action === "rename") return t.apply !== false;
  if (action === "code_actions") return t.apply === true;
  return action === "rename_file" || action === "request";
};

// The roots of the session's `local://` sandbox, as OMP's `resolveLocalRoot` picks them: `<artifacts>/local`, and
// the short `<tmp>/omp-local/<session>` root it falls back to (no session file, or a Windows path too long).
// Undefined when the host does not expose its artifacts directory: then a `local://` target cannot be named.
export const localRoots = (ctx: OmpContext): string[] | undefined => {
  const manager = ctx.sessionManager;
  if (typeof manager?.getArtifactsDir !== "function") return undefined;
  const id = (manager.getSessionId?.() ?? "session").replace(
    /[^a-zA-Z0-9_.-]/gu,
    "_",
  );
  const short = join(
    tmpdir(),
    "omp-local",
    id && id !== "." && id !== ".." ? id : "session",
  );
  try {
    const artifacts = manager.getArtifactsDir();
    return artifacts ? [resolve(artifacts, "local"), short] : [short];
  } catch {
    return undefined;
  }
};

const gated = (
  tool: string,
  t: Record<string, unknown>,
  targets: Targets,
): { input: unknown; tool: string } => ({
  tool,
  input: {
    ...t,
    paths: targets.paths,
    ...(targets.complete ? {} : { pathsIncomplete: true }),
  },
});

// The tool call the guard evaluates. A tool that writes files gets `paths`: every file it can write, resolved as
// OMP resolves it, the raw input kept so the patch parsers still see it; `pathsIncomplete` when that set cannot be
// known before the call. A writing `lsp` action and a `resolve` are checked as edits. The result is gate-only: it
// is never handed back to the tool.
export async function guardCall(
  tool: string,
  input: unknown,
  scope: HostScope,
): Promise<{ input: unknown; tool: string }> {
  const t = record(input);
  switch (tool) {
    case "edit":
      return gated(tool, t, editTargets(t, scope));
    case "write":
      return gated(tool, t, writeTargets(strings(t.path), scope));
    case "tts":
      return gated(tool, t, writeTargets(strings(t.output_path), scope));
    case "ast_edit":
      return gated(tool, t, await astEditTargets(t, scope));
    case "lsp":
      return lspWrites(t)
        ? gated(
            "edit",
            {},
            {
              complete: false,
              paths: writeTargets(
                [...strings(t.file), ...strings(t.new_name)],
                scope,
              ).paths,
            },
          )
        : { tool, input };
    // `resolve` applies whatever staged action heads OMP's pending queue: an ast_edit preview, or a custom tool's or
    // extension's action, made under any earlier policy. The extension API exposes neither the head nor its files,
    // so the set is never complete. `reject` only discards and passes.
    case "resolve":
      return gated("edit", {}, { complete: false, paths: [] });
    default:
      return { tool, input };
  }
}

// How many ast_edit previews wait for a `resolve` at once: older ones are dropped, and their files go unlinted.
const PENDING_PREVIEWS = 16;

const askTimeout = (vars: NodeJS.ProcessEnv): number => {
  const raw = vars.GUARD_ASK_TIMEOUT_MS;
  return raw !== undefined && !Number.isNaN(Number(raw)) ? Number(raw) : 60_000;
};

export default function ompGuardExtension(api: OmpApi, deps?: GuardDeps): void {
  const guard = createGuard({ harness: "omp", deps });
  const vars = deps?.env ?? process.env;
  // each confirm in flight, so a shutdown can close its dialog instead of leaving it waiting
  const pending = new Set<AbortController>();
  let blocked = false;
  // each allowed ast_edit call's complete target set, by tool call id, until its preview result
  const astCalls = new Map<string, ReadonlySet<string> | null>();
  // previews awaiting `resolve`: each its complete target set, or null when the set could not be named
  const previews: (ReadonlySet<string> | null)[] = [];

  const isChild = (ctx: OmpContext): boolean => ctx.agent?.kind === "sub";
  const sessionOf = (ctx: OmpContext): string | undefined =>
    ctx.sessionManager?.getSessionId?.();
  const agentOf = (ctx: OmpContext): string | undefined =>
    isChild(ctx) ? ctx.agent?.id : undefined;
  const scopeOf = (ctx: OmpContext): HostScope => ({
    cwd: ctx.cwd,
    localRoots: localRoots(ctx),
  });

  api.on("tool_call", async (event, ctx) => {
    const call = await guardCall(
      event.toolName.toLowerCase(),
      event.input ?? {},
      scopeOf(ctx),
    );
    const d = await guard.preTool({
      sessionId: sessionOf(ctx),
      agentId: agentOf(ctx),
      cwd: ctx.cwd,
      ...call,
    });
    if (d.decision === "deny") return { block: true, reason: d.reason };
    if (d.decision === "ask") {
      const ask = {
        sessionId: sessionOf(ctx),
        cwd: ctx.cwd,
        tool: event.toolName,
        command:
          typeof event.input?.command === "string"
            ? event.input.command
            : undefined,
      };
      if (!ctx.hasUI) {
        await guard.askResult({ ...ask, result: "unavailable", via: "no-ui" });
        return {
          block: true,
          reason: `${d.reason ?? ""}\nNo UI to confirm this, so the command was not run: ask the user to run it.`,
        };
      }
      const timeoutMs = askTimeout(vars);
      const abort = new AbortController();
      pending.add(abort);
      const dialog = { timedOut: false };
      const started = Date.now();
      let ok: boolean | undefined;
      try {
        ok = await ctx.ui.confirm("Run this risky command?", d.reason, {
          signal: abort.signal,
          ...(timeoutMs > 0
            ? {
                timeout: timeoutMs,
                onTimeout: () => {
                  dialog.timedOut = true;
                },
              }
            : {}),
        });
      } catch {
        ok = undefined;
      } finally {
        pending.delete(abort);
      }
      const waitMs = Date.now() - started;
      if (dialog.timedOut && ok !== true) {
        await guard.askResult({ ...ask, result: "timeout", waitMs });
        return {
          block: true,
          reason: `No answer: nobody confirmed this command within ${String(timeoutMs / 1000)}s. Carry on without it, or leave it for the user.\n${d.reason ?? ""}`,
        };
      }
      if (ok === undefined) {
        await guard.askResult({
          ...ask,
          result: "unavailable",
          via: "cancelled",
          waitMs,
        });
        return {
          block: true,
          reason: `The confirmation was cancelled, so the command was not run. Carry on without it, or leave it for the user.\n${d.reason ?? ""}`,
        };
      }
      if (!ok) {
        await guard.askResult({ ...ask, result: "deny", waitMs });
        return {
          block: true,
          reason: `The user denied this command. Do not retry it or a respelling of it; ask the user what they want instead.\n${d.reason ?? ""}`,
        };
      }
      await guard.askResult({ ...ask, result: "allow", waitMs });
    }
    if (d.notice && ctx.hasUI) {
      try {
        ctx.ui.notify(d.notice, "info");
      } catch {
        // no notification: the agent still has the note
      }
    }
    if (call.tool === "ast_edit") {
      const complete = field(call.input, "pathsIncomplete") !== true;
      const paths = field(call.input, "paths");
      astCalls.set(
        event.toolCallId,
        complete && Array.isArray(paths) ? new Set(strings(paths)) : null,
      );
    }
    return d.context ? { additionalContext: d.context } : undefined;
  });

  // The files a lint after this result covers, or null for none: an edit, write or tts its own targets; an ast_edit
  // preview none yet (its set waits for `resolve`); an applied `resolve` the files it reports that a waiting preview
  // named before the call, so no walk runs twice.
  const lintPaths = async (
    tool: string,
    event: OmpToolResultEvent,
    ctx: OmpContext,
  ): Promise<unknown> => {
    if (tool === "edit" || tool === "write" || tool === "tts")
      return (await guardCall(tool, event.input ?? {}, scopeOf(ctx))).input;
    if (tool === "ast_edit") {
      const set = astCalls.get(event.toolCallId);
      astCalls.delete(event.toolCallId);
      if (
        set !== undefined &&
        Number(field(event.details, "totalReplacements")) > 0
      ) {
        previews.push(set);
        previews.splice(0, Math.max(0, previews.length - PENDING_PREVIEWS));
      }
      return null;
    }
    // a resolve result carries the applied action's own details as `sourceResultDetails`
    const applied = field(event.details, "sourceResultDetails");
    if (
      tool !== "resolve" ||
      field(event.details, "action") !== "apply" ||
      field(event.details, "sourceToolName") !== "ast_edit" ||
      field(applied, "applied") !== true
    )
      return null;
    const reported = strings(field(applied, "files")).map((f) =>
      resolve(ctx.cwd, f),
    );
    const at = previews.findIndex(
      (s) => s === null || reported.every((f) => s.has(f)),
    );
    if (at < 0) return null;
    const [set] = previews.splice(at, 1);
    return { paths: set ? reported.filter((f) => set.has(f)) : reported };
  };

  api.on("tool_result", async (event, ctx) => {
    const tool = event.toolName.toLowerCase();
    if (event.isError) {
      astCalls.delete(event.toolCallId);
      return undefined;
    }
    const input = await lintPaths(tool, event, ctx);
    if (input === null) return undefined;
    // the lint covers every file the call named, not only its first
    const note = guard.postTool({
      cwd: ctx.cwd,
      tool: tool === "resolve" ? "edit" : tool,
      input,
    });
    return note ? { additionalContext: note } : undefined;
  });

  api.on("input", async (event, ctx) => {
    await guard.prompt({
      sessionId: sessionOf(ctx),
      agentId: agentOf(ctx),
      cwd: ctx.cwd,
      prompt: event.text ?? "",
    });
    return undefined;
  });

  api.on("session_start", async (_event, ctx) => {
    guard.awake();
    if (isChild(ctx)) return;
    try {
      await guard.sessionStart({ sessionId: sessionOf(ctx), cwd: ctx.cwd });
    } catch {
      // a missing record changes nothing
    }
  });

  api.on("session_stop", async (event, ctx) => {
    if (event.signal?.aborted) return undefined;
    const reason = await guard.stop({
      cwd: ctx.cwd,
      active: event.stop_hook_active ?? blocked,
      sessionId: sessionOf(ctx) ?? event.session_id,
      agentId: agentOf(ctx),
    });
    blocked = Boolean(reason);
    if (reason) return { decision: "block", reason };
    if (!isChild(ctx) && ctx.hasUI) {
      // warn only: a notification for the user, never a continuation
      try {
        const reminder = guard.lifecycle({
          cwd: ctx.cwd,
          sessionId: sessionOf(ctx),
        });
        if (reminder) ctx.ui.notify(reminder, "warning");
      } catch {
        // a missed reminder changes nothing
      }
    }
    return undefined;
  });

  api.on("session_shutdown", async (_event, ctx) => {
    for (const abort of pending) abort.abort();
    pending.clear();
    if (isChild(ctx)) return;
    await guard.sessionEnd({ sessionId: sessionOf(ctx) });
  });
}
