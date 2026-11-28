import { type StoredSessionState } from "../services/session-store.mjs";
import {
  fire,
  lifecycleOf,
  note,
  togglesOf,
  type GuardDeps,
  type HandleResult,
} from "./respond.mjs";
import { type HookInput, type HookOutputPayload } from "../types.mjs";
import type { RunContext } from "../services/run-context.mjs";
import { staleCheck } from "../services/stale.mjs";
import { parseRules } from "../../core/toggles.mjs";
import { pluginDataDir } from "../services/data.mjs";
import { resolve, dirname, join } from "node:path";
import { homedir } from "node:os";
import { existsSync } from "node:fs";

export function onStale(
  input: HookInput,
  state: StoredSessionState,
  deps: GuardDeps,
  out: HandleResult,
  ctx: RunContext,
  session?: string,
): HandleResult {
  const toggles = togglesOf(deps, ctx);
  const decided =
    out.stdout &&
    (JSON.parse(out.stdout) as HookOutputPayload).hookSpecificOutput
      ?.permissionDecision;
  const reminded = state.reminded
    .filter((r) => r.startsWith("stale:"))
    .map((r) => r.slice(6));
  state.startCwd ??= typeof input.cwd === "string" ? input.cwd : undefined;
  const s = toggles["stale-plugins"]
    ? staleCheck({
        root: deps.pluginRoot,
        cwd: state.startCwd,
        loaded: state.plugins,
        reminded,
        harness: deps.harness,
      })
    : null;
  if (s) state.plugins = s.loaded;
  if (decided || deps.harness === "antigravity") return out;
  const contexts: string[] = [];
  const notices: string[] = [];
  const remind = (rule: string): void => {
    fire(
      deps,
      "guard.reminder",
      {
        rule,
        cmd_class: "hint",
        tool: input.tool_name ?? "",
        session_id: input.session_id,
        tool_use_id: (input as { tool_use_id?: string }).tool_use_id,
      },
      input.cwd,
    );
  };
  // An unreadable GUARD_RULES leaves every rule on: say so once per session.
  const bad = parseRules(deps.env?.GUARD_RULES).invalid;
  if (bad !== undefined && !state.reminded.includes("guard-rules")) {
    state.reminded.push("guard-rules");
    remind("guard-rules");
    const message = `GUARD_RULES has an unknown token (\`${bad}\`), so every guard rule stays on. Fix the value or unset it.`;
    contexts.push(message);
    notices.push(message);
  }
  if (s?.context) {
    state.reminded.push(...s.remind.map((r) => `stale:${r}`));
    remind("stale-plugins");
    contexts.push(s.context);
    if (s.notice) notices.push(s.notice);
  }
  // Branch lifecycle: the previous sweep's summary once per session, and the notes other hooks queued for the agent.
  if (toggles.lifecycle) {
    if (!state.reminded.includes("repo-sweep")) {
      state.reminded.push("repo-sweep");
      const notice = lifecycleOf(deps).sweepNotice(
        state.startCwd ?? ".",
        deps.env ?? {},
      );
      if (notice) {
        remind("repo-sweep");
        contexts.push(
          `${notice}\nMention it once; do not sweep further unless the user asks.`,
        );
        notices.push(notice);
      }
    }
    if (session) {
      const dataDir = deps.dataDir ?? pluginDataDir(deps.env ?? process.env);
      for (const text of lifecycleOf(deps).takeAgentNotes(dataDir, session)) {
        remind("branch-lifecycle");
        contexts.push(text);
      }
    }
  }
  if (!contexts.length) return out;
  const context = out.stdout
    ? (JSON.parse(out.stdout) as HookOutputPayload).hookSpecificOutput
        ?.additionalContext
    : null;
  return note(
    context ? `${context}\n${contexts.join("\n")}` : contexts.join("\n"),
    notices.length ? notices.join("\n") : undefined,
  );
}

export function inWorkTree(
  cwd?: string,
  env: NodeJS.ProcessEnv = {},
  plat: NodeJS.Platform = process.platform,
): boolean {
  if (typeof cwd !== "string" || !cwd) return false;
  const home = resolve(env.HOME ?? env.USERPROFILE ?? homedir());
  const isHome = (dir: string): boolean =>
    plat === "win32" ? dir.toLowerCase() === home.toLowerCase() : dir === home;
  for (let dir = resolve(cwd); ; dir = dirname(dir)) {
    if (existsSync(join(dir, ".git"))) return !isHome(dir);
    if (dir === dirname(dir) || isHome(dir)) return false;
  }
}
