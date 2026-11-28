import { type PluginVersionMap } from "../types.mjs";
import { pluginDataDir, readDataFile, appendDataFile } from "./data.mjs";
import { join, dirname } from "node:path";
import { mkdirSync, readdirSync, statSync, rmSync } from "node:fs";

export const FACTS_MAX_BYTES = 4 * 1024 * 1024;
export const WEEK_MS = 7 * 24 * 3600 * 1000;
const SESSION_HINTS = new Set(["read", "edit"]);
const MAX_PROCESSES = 4;

export interface StoredSessionState {
  announced?: boolean;
  lastTranscriptStep?: number;
  loaded: string[];
  plugins: PluginVersionMap;
  reminded: string[];
  startCwd?: string;
  unattended?: boolean;
}

export interface SessionStoreInstance {
  load(): StoredSessionState;
  save(state: StoredSessionState): void;
  sweep(): void;
}

interface RawSessionFact {
  agent?: string;
  announced?: boolean;
  cwd?: string;
  lastTranscriptStep?: number;
  loaded?: string;
  plugin?: string;
  process?: number | string;
  reminded?: string;
  unattended?: boolean;
  version?: string;
}

export function sessionStore(
  dir: string = pluginDataDir(),
  sessionId?: string,
  agentId?: string,
  processId?: number | string | null,
): SessionStoreInstance {
  const file = sessionId
    ? join(dir, "sessions", `${sessionId.replace(/[^\w-]/g, "_")}.jsonl`)
    : null;
  const agent = agentId;
  let seen: {
    announced?: boolean;
    cwd?: string;
    lastTranscriptStep?: number;
    loaded: string[];
    plugins: PluginVersionMap;
    processes: Set<string>;
    reminded: string[];
    unattended?: boolean;
  } = { reminded: [], loaded: [], plugins: {}, processes: new Set() };

  return {
    load(): StoredSessionState {
      seen = {
        announced: undefined,
        cwd: undefined,
        lastTranscriptStep: undefined,
        loaded: [],
        plugins: {},
        processes: new Set(),
        reminded: [],
        unattended: undefined,
      };
      if (!file) {
        return { reminded: [], loaded: [], plugins: {} };
      }
      const proc = processId != null ? String(processId) : "";
      // missing, or not a regular file of bounded size: no facts yet
      const text = readDataFile(file, FACTS_MAX_BYTES) ?? "";
      for (const line of text.split("\n")) {
        let fact: RawSessionFact;
        try {
          fact = JSON.parse(line) as RawSessionFact;
        } catch {
          continue;
        }
        if (typeof fact.loaded === "string") seen.loaded.push(fact.loaded);
        if (
          typeof fact.reminded === "string" &&
          (fact.agent === agent ||
            SESSION_HINTS.has(fact.reminded) ||
            fact.reminded.startsWith("stale:"))
        ) {
          seen.reminded.push(fact.reminded);
        }
        if (typeof fact.unattended === "boolean") {
          seen.unattended = fact.unattended;
        }
        if (typeof fact.lastTranscriptStep === "number") {
          seen.lastTranscriptStep = fact.lastTranscriptStep;
        }
        if (
          typeof fact.cwd === "string" &&
          (fact.process != null ? String(fact.process) : "") === proc
        ) {
          seen.cwd ??= fact.cwd;
        }
        if (
          fact.announced === true &&
          (fact.process != null ? String(fact.process) : "") === proc
        ) {
          seen.announced = true;
        }
        if (
          typeof fact.plugin === "string" &&
          typeof fact.version === "string"
        ) {
          seen.processes.add(fact.process != null ? String(fact.process) : "");
          if ((fact.process != null ? String(fact.process) : "") === proc) {
            seen.plugins[fact.plugin] ??= fact.version;
          }
        }
      }
      return {
        reminded: [...new Set(seen.reminded)],
        loaded: [...new Set(seen.loaded)],
        unattended: seen.unattended,
        plugins: { ...seen.plugins },
        startCwd: seen.cwd,
        announced: seen.announced,
        lastTranscriptStep: seen.lastTranscriptStep,
      };
    },

    save(state: StoredSessionState): void {
      if (!file) return;
      const lines: string[] = [
        ...(state.announced && !seen.announced
          ? [JSON.stringify({ announced: true, process: processId })]
          : []),
        ...[...new Set(state.loaded)]
          .filter((s) => !seen.loaded.includes(s))
          .map((s) => JSON.stringify({ loaded: s })),
        ...[...new Set(state.reminded)]
          .filter((r) => !seen.reminded.includes(r))
          .map((r) => JSON.stringify({ reminded: r, agent })),
        ...(typeof state.unattended === "boolean" &&
        state.unattended !== seen.unattended
          ? [JSON.stringify({ unattended: state.unattended })]
          : []),
        ...(typeof state.lastTranscriptStep === "number" &&
        state.lastTranscriptStep !== seen.lastTranscriptStep
          ? [JSON.stringify({ lastTranscriptStep: state.lastTranscriptStep })]
          : []),
        ...(seen.processes.has(processId != null ? String(processId) : "") ||
        seen.processes.size < MAX_PROCESSES
          ? [
              ...(typeof state.startCwd === "string" && !seen.cwd
                ? [JSON.stringify({ cwd: state.startCwd, process: processId })]
                : []),
              ...Object.entries(state.plugins)
                .filter(([p]) => !(p in seen.plugins))
                .map(([plugin, version]) =>
                  JSON.stringify({ plugin, version, process: processId }),
                ),
            ]
          : []),
      ];
      if (!lines.length) return;
      mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
      appendDataFile(file, lines.join("\n") + "\n");
    },

    sweep(): void {
      const sessions = join(dir, "sessions");
      try {
        for (const f of readdirSync(sessions)) {
          const mtime = statSync(join(sessions, f)).mtimeMs;
          if (Date.now() - mtime > WEEK_MS) {
            rmSync(join(sessions, f), { force: true });
          }
        }
      } catch {
        // no sessions dir yet
      }
    },
  };
}
