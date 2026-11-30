// What the watch loops need from the outside, declared here for the adapters (and the tests' fakes) to satisfy.
import type { Repo } from "../core/model.mjs";

export type GhResult =
  | { kind: "done"; code: number; stdout: string; stderr: string }
  | { kind: "hung" };

export interface Gh {
  /**
   * Runs `gh`; a call still running at `killAt` (epoch ms), or when `signal` aborts, is killed with its process tree
   * and comes back `hung`.
   */
  run(
    args: readonly string[],
    killAt: number,
    signal?: AbortSignal,
  ): Promise<GhResult>;
  /** Kills every call still running. */
  stopAll(): Promise<void>;
}

export interface Clock {
  now(): number;
  /** Resolves after `ms`, or at once when `signal` aborts. */
  sleep(ms: number, signal?: AbortSignal): Promise<void>;
}

export type SavedLog = { path: string } | { why: string };

export interface LogSink {
  save(runId: number, jobId: number, text: string): Promise<SavedLog>;
}

export interface Git {
  /** `git rev-parse HEAD`, or undefined outside a repository. */
  head(): Promise<string | undefined>;
}

export interface Deps {
  gh: Gh;
  clock: Clock;
  logs: LogSink;
  git: Git;
  /** One line to stdout / stderr; the sink adds the newline. */
  out: (line: string) => void;
  err: (line: string) => void;
  /** The prefix of stderr messages. */
  label: string;
}

export type Done = Extract<GhResult, { kind: "done" }>;

/** A gh call bound to the watch's deadline; throws `Hung` when the call had to be killed. */
export type Call = (label: string, args: readonly string[]) => Promise<Done>;

export interface Ctx extends Deps {
  call: Call;
  /** A call after the outcome is known: its own limit, and a hang is a failed call. */
  extra: Call;
  start: number;
  deadline: number;
}

/** The leading `gh api` arguments for a repo: its host, when it is not github.com. */
export const apiArgs = (repo: Repo): string[] =>
  repo.host ? ["api", "--hostname", repo.host] : ["api"];
