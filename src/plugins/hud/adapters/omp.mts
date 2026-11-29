// hud for oh-my-pi's native extension API. Reuses the pure pieces of the Pi adapter (piStatus, piFacts, PI_DEFAULTS),
// the repo reader and the rewrite engine, but none of the Pi host wiring: the reply rewrite is a display-only assistant
// text renderer, so the stored and provider-visible messages stay as the model wrote them.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PI_DEFAULTS, piFacts, piStatus } from "./pi.mjs";
import { readRepo } from "./repo-facts.mjs";
import { FEATURES, settings } from "../core/rewrite/settings.mjs";
import { refsRule } from "../core/rewrite/work-items.mjs";
import { rewrite } from "../core/rewrite/rewrite.mjs";
import type { Facts, ForgeRepoInfo, RepoState } from "../core/types.mjs";

const rec = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" && !Array.isArray(v)
    ? Object.fromEntries(Object.entries(v))
    : {};

const SETTLE_MS = 1500;

type Repo = RepoState & { links: ForgeRepoInfo | null };

interface OmpUi {
  setStatus?: (key: string, text: string | undefined) => void;
  notify?: (message: string, type?: string) => void;
  rerenderMessage?: (timestamp: number) => void;
}

export interface OmpContext {
  cwd?: string;
  hasUI?: boolean;
  ui?: OmpUi;
  model?: { id?: string };
  getContextUsage?: () => { percent?: number | null } | undefined;
}

export interface OmpApi {
  on: (
    event: string,
    handler: (e: Record<string, unknown>, ctx: OmpContext) => unknown,
  ) => void;
  registerAssistantTextRenderer?: (
    renderer: (input: {
      text: string;
      message?: { role?: string; timestamp?: number };
      contentIndex?: number;
      streaming?: boolean;
    }) => string | undefined,
  ) => void;
  registerCommand?: (
    name: string,
    command: {
      description: string;
      handler: (args: string, ctx: OmpContext) => Promise<void> | void;
    },
  ) => void;
}

export interface OmpDeps {
  readRepo?: (cwd: string) => Promise<Repo>;
  options?: Record<string, unknown>;
  facts?: (cwd: string) => Facts;
  hyperlinks?: () => boolean;
  env?: NodeJS.ProcessEnv;
  /** The active OMP agent directory, `getAgentDir()` of the host. */
  agentDir?: string;
}

/** hud.json in the active OMP agent directory (handed in by the entry from OMP's getAgentDir); no directory, no file, or broken JSON gives the defaults. */
export function ompOptions(
  agentDir?: string,
  read: (p: string) => string = (p) => readFileSync(p, "utf8"),
): Record<string, unknown> {
  if (!agentDir) return { ...PI_DEFAULTS };
  try {
    return {
      ...PI_DEFAULTS,
      ...rec(JSON.parse(read(join(agentDir, "hud.json")))),
    };
  } catch {
    return { ...PI_DEFAULTS };
  }
}

/** OMP exposes no terminal capability query: `hyperlinks` in hud.json wins, then FORCE_HYPERLINK, then known terminals. */
export function ompHyperlinks(
  options: Record<string, unknown>,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  if (typeof options.hyperlinks === "boolean") return options.hyperlinks;
  if (env.FORCE_HYPERLINK) return env.FORCE_HYPERLINK !== "0";
  if (env.TMUX || env.STY || env.TERM === "dumb") return false;
  if (env.KITTY_WINDOW_ID || env.WT_SESSION) return true;
  if (Number(env.VTE_VERSION ?? 0) >= 5000) return true;
  return ["iTerm.app", "WezTerm", "ghostty", "vscode", "Hyper"].includes(
    env.TERM_PROGRAM ?? "",
  );
}

interface Spawn {
  agent?: string;
  model?: string;
  thinking?: string;
}

const text = (v: unknown): string | undefined =>
  typeof v === "string" && v ? v : undefined;

export default function ompHudExtension(api: OmpApi, deps: OmpDeps = {}): void {
  const env = deps.env ?? process.env;
  let repo: Repo | null = null;
  let facts: Facts | null = null;
  let cwd: string | undefined;
  let ui: OmpUi | undefined;
  let options: Record<string, unknown> | undefined;
  // keyed `${task tool call id}#${child id}`
  const spawns = new Map<string, Spawn>();
  const rerender = new Set<number>();
  const opts = (): Record<string, unknown> =>
    (options ??= deps.options ?? ompOptions(deps.agentDir));

  const draw = (ctx: OmpContext): void => {
    try {
      if (!ctx.hasUI || !ctx.ui?.setStatus) return;
      ctx.ui.setStatus(
        "hud",
        piStatus({
          pct: ctx.getContextUsage?.()?.percent ?? null,
          model: ctx.model?.id,
          repo,
          agents: [...spawns.values()],
        }),
      );
    } catch {
      // a status line must never break a turn
    }
  };
  const refresh = async (ctx: OmpContext): Promise<void> => {
    try {
      repo = await (deps.readRepo ?? readRepo)(ctx.cwd ?? "");
    } catch {
      repo = null;
    }
    draw(ctx);
  };
  const drop = (callId: string): boolean => {
    let hit = false;
    for (const k of [...spawns.keys()])
      if (k.startsWith(`${callId}#`)) {
        spawns.delete(k);
        hit = true;
      }
    return hit;
  };

  api.on("session_start", (_e, ctx) => {
    facts = null;
    options = undefined;
    spawns.clear();
    cwd = ctx.cwd;
    ui = ctx.hasUI ? ctx.ui : undefined;
    void refresh(ctx);
    return undefined;
  });
  api.on("turn_end", (_e, ctx) => {
    draw(ctx);
    return undefined;
  });
  api.on("agent_end", (e, ctx) => {
    if (e.willContinue || e.awaitingAsyncWork) return undefined;
    void refresh(ctx);
    return undefined;
  });

  // The task tool reports every child as details.progress; that is the only source of a child's identity, model and
  // effort. before_subagent_spawn carries no tool-call id, so it is not used to correlate children.
  const track = (callId: string, details: unknown): boolean => {
    const progress = rec(details).progress;
    if (!Array.isArray(progress)) return false;
    const had = drop(callId);
    progress.forEach((row: unknown, i: number) => {
      const r = rec(row);
      if (r.status !== "pending" && r.status !== "running") return;
      const id =
        text(r.id) ?? String(typeof r.index === "number" ? r.index : i);
      spawns.set(`${callId}#${id}`, {
        agent: text(r.agent) ?? "task",
        model: text(r.resolvedModelIdentity),
        thinking: text(r.resolvedThinkingLevel),
      });
    });
    return had || spawns.size > 0;
  };
  api.on("tool_execution_update", (e, ctx) => {
    if (e.toolName !== "task") return undefined;
    if (track(String(e.toolCallId), rec(e.partialResult).details)) draw(ctx);
    return undefined;
  });
  api.on("tool_execution_end", (e, ctx) => {
    if (drop(String(e.toolCallId))) draw(ctx);
    return undefined;
  });

  api.registerCommand?.("refresh-refs", {
    description:
      "Look up the issue and PR states, files and commits in the next replies again",
    handler: (_args, ctx) => {
      facts = null;
      ctx.ui?.notify?.(
        "hud: lookups cleared; the next replies look them up again.",
        "info",
      );
    },
  });

  api.on("before_agent_start", (e) => {
    const rule = refsRule(repo?.links ?? null, settings(opts(), env, false));
    const prompt = e.systemPrompt;
    if (!rule || !Array.isArray(prompt) || prompt.includes(rule))
      return undefined;
    return { systemPrompt: [...prompt.map(String), rule] };
  });

  // Display only: runs synchronously on every draw, so it reads cached lookups and starts the missing ones.
  api.registerAssistantTextRenderer?.(({ text: shown, message, streaming }) => {
    try {
      if (!cwd || (message?.role && message.role !== "assistant"))
        return undefined;
      const all = settings(opts(), env, false);
      const secrets = all.f.replySecrets && { glyph: false, colour: false };
      const links = (deps.hyperlinks ?? (() => ompHyperlinks(opts(), env)))();
      const o = links
        ? all
        : {
            ...all,
            f: {
              ...Object.fromEntries(FEATURES.map((k) => [k, null])),
              replySecrets: secrets,
            },
          };
      const f = (facts ??= (deps.facts ?? piFacts)(cwd));
      const out = rewrite(
        shown,
        o as never,
        {
          repo: repo?.links ?? null,
          cwd,
          home: env.HOME ?? env.USERPROFILE,
          now: Date.now(),
          // only a block the host marks finished is drawn without the cut-off tail masked
          streaming: streaming !== false,
        },
        f,
      );
      const ts = message?.timestamp;
      if (f.pending && ui?.rerenderMessage && typeof ts === "number") {
        if (!rerender.has(ts)) {
          rerender.add(ts);
          void f.settle(SETTLE_MS).then(() => {
            rerender.delete(ts);
            try {
              ui?.rerenderMessage?.(ts);
            } catch {
              // the reply stays drawn as it is
            }
          });
        }
      }
      return out === shown ? undefined : out;
    } catch {
      return undefined;
    }
  });
}
