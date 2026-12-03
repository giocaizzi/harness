// Shared types for Codex rollout lines/payloads, opencode plugin client/events, and pi and OMP extension API/context.

export interface CodexHookPayload {
  hook_event_name?: string;
  session_id: string;
  transcript_path: string;
  turn_id: string;
}

export interface CodexTurnFacts {
  error: boolean;
  pct: number | null;
  startedMs: number | null;
}

export interface CodexStopOptions {
  dataDir: string;
  now?: number;
  play?: (clip: string) => void;
  read?: (filePath: string) => string;
}

export interface CodexStopResult {
  systemMessage?: string;
}

export interface OpencodeTokens {
  cache: {
    read: number;
    write: number;
  };
  input: number;
  output: number;
  reasoning: number;
}

/** The `data` of the opencode 2 events sounds reads. */
export interface OpencodeEventData {
  sessionID?: string;
  parentID?: string;
  model?: { id?: string; providerID?: string };
  tokens?: OpencodeTokens;
  error?: { type?: string };
}

export interface OpencodeModelInfo {
  id: string;
  providerID: string;
  limit?: { context?: number };
}

/** What opencode 2 hands a TUI plugin's `setup`: only the parts sounds uses. */
export interface OpencodeTuiContext {
  location?: unknown;
  data: {
    on: (
      type: string,
      cb: (event: { data?: OpencodeEventData }) => void,
    ) => () => void;
    location: {
      default: () => unknown;
      model: {
        sync: (location: unknown) => Promise<unknown>;
        list: (location: unknown) => readonly OpencodeModelInfo[] | undefined;
      };
    };
  };
  ui: {
    toast: { show: (toast: { message: string; variant: "info" }) => void };
  };
}

export interface OpencodeDependencies {
  bell?: () => void;
  now?: () => number;
  play?: (clip: string) => void;
}

export interface PiContext {
  getContextUsage?: () => { percent?: number | null } | null | undefined;
  hasUI?: boolean;
  ui: {
    notify: (text: string, level: "info") => void;
  };
}

export interface PiMessageEndEvent {
  message?: {
    stopReason?: string;
  };
}

export interface PiAgentSettledEvent {
  aborted?: boolean;
}

export interface PiExtensionApi {
  on(event: "agent_start" | "session_compact", handler: () => void): void;
  on(event: "message_end", handler: (event: PiMessageEndEvent) => void): void;
  on(
    event: "agent_settled",
    handler: (event: PiAgentSettledEvent, context: PiContext) => void,
  ): void;
  on(
    event: "ui_prompt_start",
    handler: (event: unknown, context: PiContext) => void,
  ): void;
}

export interface PiDependencies {
  bell?: () => void;
  play?: (clip: string) => void;
}

export interface OmpContext {
  agent?: { id?: string; kind?: string };
  getContextUsage?: () => { percent?: number | null } | null | undefined;
  hasUI?: boolean;
  ui?: {
    notify: (text: string, level: "info") => void;
  };
}

export interface OmpMessageEndEvent {
  message?: {
    role?: string;
    stopReason?: string;
  };
}

export interface OmpAgentEndEvent {
  awaitingAsyncWork?: boolean;
  willContinue?: boolean;
}

export interface OmpExtensionApi {
  on(event: "agent_start" | "session_compact", handler: () => void): void;
  on(event: "message_end", handler: (event: OmpMessageEndEvent) => void): void;
  on(
    event: "agent_end",
    handler: (event: OmpAgentEndEvent, context: OmpContext) => void,
  ): void;
}

export interface OmpDependencies {
  bell?: () => void;
  now?: () => number;
  play?: (clip: string) => void;
}
