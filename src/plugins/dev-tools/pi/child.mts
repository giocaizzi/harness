import type { AgentArgsInput, ChildIds, RunResult } from "./types.mjs";
import { existsSync } from "node:fs";
import { spawn } from "node:child_process";

/** Build the `pi` argv for a single subagent invocation. */
export function piArgs(
  agent: AgentArgsInput,
  task: string,
  promptFile: string,
  model?: string,
): string[] {
  return [
    "-p",
    "--no-session",
    ...(model ? ["--model", model] : []),
    ...(agent.thinking ? ["--thinking", agent.thinking] : []),
    ...(agent.tools?.length ? ["--tools", agent.tools.join(",")] : []),
    "--append-system-prompt",
    promptFile,
    `Task: ${task}`,
  ];
}

// How to start pi again: the running entry point under the same node, else `pi` on PATH.
export const piCommand = (entry: string | undefined): string[] => {
  return entry && existsSync(entry) ? [process.execPath, entry] : ["pi"];
};

// The child's environment: the guard's stop check and result gate are off there, since the parent's own stop
// runs them once the subagent's work is part of its turn; and the guard keeps the child's reminders as its own agent's within the
// parent session, so the skills either loads count for both.
// `PI_SUBAGENT_DEPTH` counts the nesting: an agent without a `tools` list (driver, escalate) gets this tool again in its
// child, so a driver can fan out to workers, and the tool refuses past `MAX_DEPTH` (Claude Code's default limit).

/** Return the current subagent nesting depth from `PI_SUBAGENT_DEPTH`. */
export const depthOf = (env: NodeJS.ProcessEnv = process.env): number =>
  Number.parseInt(env.PI_SUBAGENT_DEPTH ?? "0", 10) || 0;

/** Build the child environment with guard stop checks off and nesting depth incremented. */
export const childEnv = (
  env: NodeJS.ProcessEnv = process.env,
  { session, agent }: ChildIds = {},
): NodeJS.ProcessEnv => {
  const child: NodeJS.ProcessEnv = {
    ...env,
    GUARD_STOP_CHECK: "off",
    GUARD_RESULT_GATE: "off",
    PI_SUBAGENT_DEPTH: String(depthOf(env) + 1),
  };
  if (session) {
    child.GUARD_PARENT_SESSION = session;
    if (agent) {
      child.GUARD_AGENT_ID = agent;
    }
  }
  return child;
};

export function run(
  argv: string[],
  cwd: string | undefined,
  signal: AbortSignal | undefined,
  ids: ChildIds,
): Promise<RunResult> {
  return new Promise((resolve) => {
    const command = argv[0];
    if (!command) {
      resolve({ code: 1, out: "", err: "Missing command" });
      return;
    }
    const child = spawn(command, argv.slice(1), {
      cwd,
      signal,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
      env: childEnv(process.env, ids),
    });
    let out = "";
    let err = "";
    child.stdout.on("data", (d: Buffer) => {
      out += d.toString();
    });
    child.stderr.on("data", (d: Buffer) => {
      err += d.toString();
    });
    child.on("error", (e: Error) => {
      resolve({ code: 1, out, err: err + e.message });
    });
    child.on("close", (code) => {
      resolve({ code, out, err });
    });
  });
}
