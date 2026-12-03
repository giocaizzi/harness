// hud for oh-my-pi's native extension API. Reuses the pure pieces of the Pi adapter (piFacts, PI_DEFAULTS),
// the repo reader and the rewrite engine, but none of the Pi host wiring: the reply rewrite is a display-only assistant
// text renderer, so the stored and provider-visible messages stay as the model wrote them. The focus view is a
// display-only transcript presenter (omp-focus.mts); clickable web links are a claimed link scheme (omp-links.mts).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ompFocus } from "./omp-focus.mjs";
import type { SettingHandle, TranscriptAnswer } from "./omp-focus.mjs";
import { mouseSetting, ompLinks } from "./omp-links.mjs";
import type { Exec, LinksUi } from "./omp-links.mjs";
import { PI_DEFAULTS, piFacts } from "./pi.mjs";
import { readRepo } from "./repo-facts.mjs";
import { isFocusView } from "../core/detail/view.mjs";
import { settings } from "../core/rewrite/settings.mjs";
import { refsRule } from "../core/rewrite/work-items.mjs";
import { rewrite } from "../core/rewrite/rewrite.mjs";
import type { Facts, ForgeRepoInfo, RepoState } from "../core/types.mjs";

const rec = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" && !Array.isArray(v)
    ? Object.fromEntries(Object.entries(v))
    : {};

const SETTLE_MS = 1500;

type Repo = RepoState & { links: ForgeRepoInfo | null };

interface OmpUi extends LinksUi {
  notify?: (message: string, type?: string) => void;
  rerenderMessage?: (timestamp: number) => void;
  refreshTranscript?: (ids: string[]) => void;
}

export interface OmpContext {
  cwd?: string;
  hasUI?: boolean;
  ui?: OmpUi;
  agent?: { kind?: string };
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
  registerTranscriptPresenter?: (
    presenter: (block: unknown) => TranscriptAnswer,
  ) => unknown;
  registerLinkScheme?: (scheme: string) => void;
  /** The host's package root: its settings and the setting handles it exports. */
  pi?: {
    settings?: unknown;
    cfgExtensionTranscriptPresenters?: SettingHandle;
    cfgTuiMouse?: SettingHandle;
  };
}

export interface OmpDeps {
  readRepo?: (cwd: string) => Promise<Repo>;
  options?: Record<string, unknown>;
  facts?: (cwd: string) => Facts;
  env?: NodeJS.ProcessEnv;
  /** The active OMP agent directory, `getAgentDir()` of the host. */
  agentDir?: string;
  /** Runs the system opener for a clicked link (no shell); the default is `execFile`. */
  exec?: Exec;
  platform?: string;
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

export default function ompHudExtension(api: OmpApi, deps: OmpDeps = {}): void {
  const env = deps.env ?? process.env;
  let repo: Repo | null = null;
  let facts: Facts | null = null;
  let cwd: string | undefined;
  let ui: OmpUi | undefined;
  let options: Record<string, unknown> | undefined;
  const rerender = new Set<number>();
  const opts = (): Record<string, unknown> =>
    (options ??= deps.options ?? ompOptions(deps.agentDir));
  const focus = ompFocus({
    presenters: typeof api.registerTranscriptPresenter === "function",
    setting: api.pi?.cfgExtensionTranscriptPresenters,
    scope: api.pi?.settings,
  });
  const links = ompLinks({
    registerLinkScheme: api.registerLinkScheme?.bind(api),
    mouse: mouseSetting(api.pi),
    scope: api.pi?.settings,
    ...(deps.exec ? { exec: deps.exec } : {}),
    ...(deps.platform ? { platform: deps.platform } : {}),
  });
  const clickable = (): boolean => opts().clickableLinks !== false;
  links.load(clickable());

  const refresh = async (ctx: OmpContext): Promise<void> => {
    try {
      repo = await (deps.readRepo ?? readRepo)(ctx.cwd ?? "");
    } catch {
      repo = null;
    }
  };
  api.on("session_start", (_e, ctx) => {
    facts = null;
    options = undefined;
    cwd = ctx.cwd;
    ui = ctx.hasUI ? ctx.ui : undefined;
    focus.sessionStart(ctx, isFocusView(opts().viewMode));
    links.sessionStart(ctx, ctx.hasUI === true, clickable());
    void refresh(ctx);
    return undefined;
  });
  api.on("agent_start", () => {
    focus.agentStart();
    return undefined;
  });
  api.on("agent_end", (e, ctx) => {
    focus.agentEnd(e);
    if (e.willContinue || e.awaitingAsyncWork) return undefined;
    void refresh(ctx);
    return undefined;
  });
  api.on("tool_call", (e, ctx) => {
    focus.toolCall(e, ctx);
    return undefined;
  });
  api.on("tool_result", (e, ctx) => {
    focus.toolResult(e, ctx);
    return undefined;
  });
  api.on("link_activate", (e, ctx) => links.activate(e, ctx));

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
  api.registerCommand?.("focus", {
    description:
      "Focus view: each prompt's tool calls as one summary line (Ctrl+O expands them); on, off or toggle",
    handler: (args, ctx) => {
      focus.command(args, ctx);
    },
  });
  // Display only, and asked only while extensionRenderers.transcriptPresenters is on; focus off answers nothing.
  api.registerTranscriptPresenter?.((block) => {
    try {
      return focus.present(block);
    } catch {
      return undefined;
    }
  });

  api.on("before_agent_start", (e) => {
    const rule = refsRule(repo?.links ?? null, settings(opts(), env, false));
    const prompt = e.systemPrompt;
    if (!rule || !Array.isArray(prompt) || prompt.includes(rule))
      return undefined;
    return { systemPrompt: [...prompt.map(String), rule] };
  });

  /** hud's reply rewrite of `shown`, or `shown` itself; starts the missing lookups and redraws when they land. */
  const hudRewrite = (
    shown: string,
    message: { timestamp?: number } | undefined,
    streaming: boolean | undefined,
  ): string => {
    if (!cwd) return shown;
    const o = settings(opts(), env, false);
    const f = (facts ??= (deps.facts ?? piFacts)(cwd));
    const out = rewrite(
      shown,
      o,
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
    return out;
  };

  // Display only: runs synchronously on every draw, so it reads cached lookups and starts the missing ones. The links
  // run after hud's rewrite, so the links it adds are clickable too.
  api.registerAssistantTextRenderer?.(({ text: shown, message, streaming }) => {
    if (message?.role && message.role !== "assistant") return undefined;
    let out = shown;
    try {
      out = hudRewrite(shown, message, streaming);
    } catch {
      // drawn without hud's rewrite
    }
    try {
      out = links.render(out, shown, clickable());
    } catch {
      // drawn without clickable links
    }
    return out === shown ? undefined : out;
  });
}
