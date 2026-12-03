import { readRepo, run } from "./repo-facts.mjs";
import type {
  RepoState,
  ForgeRepoInfo,
  Facts,
  WorkItemReference,
} from "../core/types.mjs";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";
import { createFacts } from "../core/rewrite/facts.mjs";
import { fetchState } from "./forge-state.mjs";
import { refsRule } from "../core/rewrite/work-items.mjs";
import { settings, FEATURES } from "../core/rewrite/settings.mjs";
import { rewrite } from "../core/rewrite/rewrite.mjs";
import { stat } from "node:fs/promises";

export interface PiMessageBlock {
  type: string;
  text?: string;
  [key: string]: unknown;
}

export interface PiMessage {
  role: string;
  content: PiMessageBlock[];
  [key: string]: unknown;
}

export function rewriteMessage(
  message: PiMessage,
  fn: (text: string) => string,
): PiMessage | null {
  if (message.role !== "assistant" || !Array.isArray(message.content))
    return null;
  let changed = false;
  const content: PiMessageBlock[] = [];
  for (const b of message.content) {
    if (b.type !== "text" || typeof b.text !== "string") {
      content.push(b);
      continue;
    }
    const text = fn(b.text);
    if (text !== b.text) changed = true;
    content.push(text === b.text ? b : { ...b, text });
  }
  return changed ? { ...message, content } : null;
}

export const PI_DEFAULTS = { replyTimes: "off" } as const;

export function piOptions(
  env: NodeJS.ProcessEnv = process.env,
  read: (p: string) => string = (p) => readFileSync(p, "utf8"),
): Record<string, unknown> {
  const dir =
    env.PI_CODING_AGENT_DIR ??
    join(env.HOME ?? env.USERPROFILE ?? homedir(), ".pi", "agent");
  try {
    return {
      ...PI_DEFAULTS,
      ...(JSON.parse(read(join(dir, "hud.json"))) as Record<string, unknown>),
    };
  } catch {
    return { ...PI_DEFAULTS };
  }
}

export function piFacts(
  cwd: string,
  exec: (argv: string[], cwd?: string) => Promise<string | null> = run,
): Facts {
  return createFacts({
    stat: async (p: string): Promise<string | null> => {
      try {
        const s = await stat(p);
        return s.isDirectory() ? "dir" : s.isFile() ? "file" : null;
      } catch {
        return null;
      }
    },
    commit: async (sha: string): Promise<boolean> =>
      (await exec(["git", "cat-file", "-e", `${sha}^{commit}`], cwd)) !== null,
    state: (
      r: ForgeRepoInfo,
      ref: WorkItemReference,
    ): Promise<{ kind: string; state: string } | null> =>
      fetchState((argv) => exec(argv, cwd), r, ref),
  });
}

const SETTLE_MS = 1500;

export interface PiExtensionApi {
  on: (
    event: string,
    handler: (
      e: Record<string, unknown>,
      ctx: Record<string, unknown>,
    ) => Promise<unknown> | undefined,
  ) => void;
  registerCommand?: (
    name: string,
    command: {
      description: string;
      handler: (args: string, ctx: Record<string, unknown>) => Promise<void>;
    },
  ) => void;
}

export interface PiDeps {
  readRepo?: (
    cwd: string,
  ) => Promise<RepoState & { links: ForgeRepoInfo | null }>;
  options?: Record<string, unknown>;
  facts?: (cwd: string) => Facts;
  hyperlinks?: () => Promise<boolean>;
  env?: NodeJS.ProcessEnv;
}

export default function hudExtension(
  pi: PiExtensionApi,
  deps: PiDeps = {},
): void {
  const env = deps.env ?? process.env;
  let repo: (RepoState & { links: ForgeRepoInfo | null }) | null = null;
  let facts: Facts | null = null;
  const refresh = async (ctx: Record<string, unknown>): Promise<void> => {
    try {
      repo = await (deps.readRepo ?? readRepo)(ctx.cwd as string);
    } catch {
      repo = null;
    }
  };
  pi.on("session_start", (_e, ctx) => {
    facts = null;
    void refresh(ctx);
  });
  pi.registerCommand?.("refresh-refs", {
    description:
      "Look up the issue and PR states, files and commits in the next replies again",
    handler: async (_args, ctx) => {
      await Promise.resolve();
      facts = null;
      const ui = ctx.ui as
        { notify?: (msg: string, type: string) => void } | undefined;
      ui?.notify?.(
        "hud: lookups cleared; the next replies look them up again.",
        "info",
      );
    },
  });
  pi.on("before_agent_start", (e) => {
    const opts = e.systemPromptOptions as
      { promptGuidelines?: string[] } | undefined;
    if (!opts) return;
    const rule = refsRule(
      repo?.links ?? null,
      settings(deps.options ?? piOptions(), env, false),
    );
    if (!rule) return;
    const g = (opts.promptGuidelines ??= []);
    if (!g.includes(rule)) g.push(rule);
  });
  pi.on("agent_settled", (_e, ctx) => void refresh(ctx));
  pi.on("message_end", async (e, ctx) => {
    try {
      const links = Boolean(ctx.hasUI) && Boolean(await deps.hyperlinks?.());
      const all = settings(deps.options ?? piOptions(), env, false);
      const secrets = all.f.replySecrets && { glyph: false, colour: false };
      const o = links
        ? all
        : {
            ...all,
            f: {
              ...Object.fromEntries(FEATURES.map((k) => [k, null])),
              replySecrets: secrets,
            },
          };
      facts ??= (deps.facts ?? piFacts)(ctx.cwd as string);
      const c = {
        repo: repo?.links ?? null,
        cwd: ctx.cwd as string,
        home: env.HOME ?? env.USERPROFILE,
        now: Date.now(),
      };
      const once = (): PiMessage | null =>
        rewriteMessage(e.message as PiMessage, (t) =>
          rewrite(t, o as never, c, facts as never),
        );
      let message = once();
      if (facts.pending) {
        await facts.settle(SETTLE_MS);
        message = once();
      }
      return message ? { message } : undefined;
    } catch {
      return undefined;
    }
  });
}
