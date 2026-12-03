// The focus view for oh-my-pi: a transcript presenter that draws each user prompt's run of tool calls as one summary
// line on the run's first call and hides the others. OMP asks the presenter again at any time, so its answer depends
// only on the block id and the per-call state kept here, never reset per run.
import { diffStat, focusSummary } from "../core/detail/focus.mjs";
import type { FocusCall, FocusStatus } from "../core/detail/focus.mjs";

const SETTING = "extensionRenderers.transcriptPresenters";

const rec = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" && !Array.isArray(v)
    ? Object.fromEntries(Object.entries(v))
    : {};
const str = (v: unknown): string | undefined =>
  typeof v === "string" && v ? v : undefined;

/** A read's path without its `:50-80` / `:raw` selector, so two ranges of one file count as one file. */
const filePath = (p: string): string => p.replace(/:(?:raw|-?\d)[^/]*$/, "");

export interface FocusUi {
  notify?: (message: string, type?: string) => void;
  refreshTranscript?: (ids: string[]) => void;
}

export interface FocusContext {
  ui?: FocusUi;
  agent?: { kind?: string };
}

/** OMP's handle of a registered setting (`cfgExtensionTranscriptPresenters`); the scope is the host's settings. */
export interface SettingHandle {
  get: (scope: unknown) => unknown;
  isConfigured: (scope: unknown) => boolean;
  override: (scope: unknown, value: boolean) => void;
  clearOverride: (scope: unknown) => void;
}

export type TranscriptAnswer =
  undefined | "hidden" | { compact: { label: string } };

export interface FocusHost {
  /** Whether the host can present transcript blocks at all. */
  presenters: boolean;
  setting?: SettingHandle;
  scope?: unknown;
}

interface Call extends FocusCall {
  tool: string;
  status: FocusStatus;
  paths?: string[];
  added?: number;
  removed?: number;
}

/** OMP's edit result details: one diff, or one per file. */
function editFacts(
  details: unknown,
): Pick<Call, "paths" | "added" | "removed"> {
  const d = rec(details);
  const files = Array.isArray(d.perFileResults)
    ? d.perFileResults.map(rec)
    : [];
  const replaced = Array.isArray(d.fileReplacements)
    ? d.fileReplacements.map(rec)
    : [];
  const paths = [...files, ...replaced]
    .map((f) => str(f.path))
    .filter((p): p is string => p !== undefined);
  const single = str(d.path);
  if (single && paths.length === 0) paths.push(single);
  const diffs = files.length
    ? files.map((f) => str(f.diff) ?? "")
    : [str(d.diff) ?? ""];
  if (!diffs.some(Boolean)) return paths.length ? { paths } : {};
  const stat = diffs.reduce(
    (sum, diff) => {
      const s = diffStat(diff);
      return { added: sum.added + s.added, removed: sum.removed + s.removed };
    },
    { added: 0, removed: 0 },
  );
  return { ...(paths.length ? { paths } : {}), ...stat };
}

export function ompFocus(host: FocusHost) {
  /** The tool calls of every run, keyed by toolCallId; a run is the list of its call ids. */
  const calls = new Map<string, Call>();
  const runOf = new Map<string, string[]>();
  let run: string[] | null = null;
  let forced = false;
  let toggled = false;
  let overridden = false;
  let asked = false;
  let warned = false;
  const on = (): boolean => forced || toggled;

  const refresh = (ctx: FocusContext, ids: string[]): void => {
    try {
      if (ids.length) ctx.ui?.refreshTranscript?.(ids);
    } catch {
      // the transcript stays drawn as it is
    }
  };
  const warn = (ctx: FocusContext, message: string): void => {
    if (warned) return;
    warned = true;
    ctx.ui?.notify?.(message, "warning");
  };

  /** Turns OMP's presenter setting on for this process when the user left it unset; never persisted. */
  const enable = (ctx: FocusContext): void => {
    if (!host.presenters) {
      warn(ctx, "hud: the focus view needs an OMP with transcript presenters.");
      return;
    }
    const { setting, scope } = host;
    const hint = `hud: the focus view needs ${SETTING}: omp config set ${SETTING} true`;
    if (!setting) {
      if (!asked) warn(ctx, hint);
      return;
    }
    try {
      if (setting.get(scope) === true) return;
      if (setting.isConfigured(scope)) {
        warn(ctx, hint);
        return;
      }
      setting.override(scope, true);
      overridden = true;
    } catch {
      warn(ctx, hint);
    }
  };
  const release = (): void => {
    if (!overridden || on()) return;
    overridden = false;
    try {
      host.setting?.clearOverride(host.scope);
    } catch {
      // the override stays until OMP exits
    }
  };

  return {
    /** Session start: `viewMode: "focus"` forces the view on and wins over the toggle. */
    sessionStart(ctx: FocusContext, viewModeFocus: boolean): void {
      forced = viewModeFocus;
      toggled = false;
      run = null;
      if (forced) enable(ctx);
      else release();
    },
    agentStart(): void {
      run ??= [];
    },
    /** A terminal agent end closes the run; a continuing one keeps it open. */
    agentEnd(e: Record<string, unknown>): void {
      if (!e.willContinue && !e.awaitingAsyncWork) run = null;
    },
    toolCall(e: Record<string, unknown>, ctx: FocusContext): void {
      const id = str(e.toolCallId);
      // nested eval calls draw no block of their own; an advisor's calls are not the session's
      if (!id || e.parentToolCallId || ctx.agent?.kind === "sub") return;
      if (calls.has(id)) return;
      const tool = str(e.toolName) ?? "tool";
      const input = rec(e.input);
      const path = str(input.path) ?? str(input.file_path);
      const lower = tool.toLowerCase();
      calls.set(id, {
        tool,
        status: "running",
        ...(path && (lower === "read" || lower === "write")
          ? { paths: [filePath(path)] }
          : {}),
      });
      run ??= [];
      run.push(id);
      runOf.set(id, run);
      if (on()) refresh(ctx, [...new Set([id, run[0] ?? id])]);
    },
    toolResult(e: Record<string, unknown>, ctx: FocusContext): void {
      const id = str(e.toolCallId);
      const call = id ? calls.get(id) : undefined;
      if (!id || !call) return;
      call.status = e.isError ? "failed" : "ok";
      if (["edit", "ast_edit", "multiedit"].includes(call.tool.toLowerCase()))
        Object.assign(call, editFacts(e.details));
      const first = runOf.get(id)?.[0];
      if (on() && first) refresh(ctx, [first]);
    },
    /** `/focus [on|off]`: the session's toggle; `viewMode: "focus"` keeps it on. */
    command(args: string, ctx: FocusContext): void {
      const want = args.trim().toLowerCase();
      if (forced) {
        ctx.ui?.notify?.(
          'hud: the focus view stays on: hud.json sets "viewMode": "focus".',
          "info",
        );
        return;
      }
      toggled = want === "on" ? true : want === "off" ? false : !toggled;
      if (toggled) enable(ctx);
      else release();
      refresh(ctx, [...calls.keys()]);
      ctx.ui?.notify?.(
        toggled
          ? "hud: focus view on; each prompt's tool calls draw as one line (Ctrl+O expands them)."
          : "hud: focus view off.",
        "info",
      );
    },
    present(block: unknown): TranscriptAnswer {
      asked = true;
      if (!on()) return undefined;
      const b = rec(block);
      const id = str(b.id);
      if (b.type !== "toolCall" || !id) return undefined;
      const ids = runOf.get(id);
      if (!ids) return undefined;
      if (ids[0] !== id) return "hidden";
      const label = focusSummary(
        ids.map((x) => calls.get(x)).filter((c): c is Call => c !== undefined),
      );
      return label ? { compact: { label } } : undefined;
    },
  };
}
