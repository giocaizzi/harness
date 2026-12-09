import {
  DEFAULT_TIMEOUT_MS,
  defaultSyncRunner,
  fingerprint,
  getErrorCode,
  runDetached,
  type RunDetachedResult,
  type SyncRunner,
} from "./runner.mjs";
import { gateFailClosed, type CheckerOpts } from "./result-gate.mjs";
import { type StopReminderOptions } from "./stop-check.mjs";
import {
  changes,
  hostStrain,
  lastGreen,
  lock,
  markGreen,
} from "./green-state.mjs";
import {
  type HookInput,
  type StopDecision,
  type HookSpecificOutput,
} from "../../types.mjs";
import { docsOnly } from "../../../core/docsonly.mjs";
import { failedTarget, scrub } from "../../services/telemetry.mjs";
import { ruleOn } from "../../../core/toggles.mjs";

export interface StopCheckOptions {
  exec?: (
    cmd: string,
    args: readonly string[],
    opts: {
      cwd: string;
      encoding: string;
      timeout: number;
      windowsHide: boolean;
    },
  ) => Promise<RunDetachedResult>;
  gate?: CheckerOpts;
  report?: (attrs: Record<string, unknown>) => void;
  strain?: (cwd: string) => string | null;
  // Called with the gate's answer (null = the result passed) before the make check starts, so a crash during the check
  // cannot undo what the gate decided.
  onGate?: (reason: string | null) => void;
  // The branch lifecycle reminder merged into the answer as a systemMessage; `false` leaves it to the caller.
  reminder?: false | StopReminderOptions;
}

// What the gate decided so far, for a crash later in the stop.
export interface GateState {
  done: boolean;
  reason: string | null;
}

const blockOf = (reason: string): StopCheckResult => ({
  decision: "block",
  reason,
  hookSpecificOutput: { hookEventName: "Stop", decision: "block", reason },
});

// The answer to a crash: nothing for a gate that passed, the gate's own block for one that blocked, and the fail-closed
// gate answer when the gate had not finished.
export function crashAnswer(
  gate: GateState,
  env: NodeJS.ProcessEnv,
  input: HookInput,
  why = "internal error",
): StopCheckResult | null {
  if (gate.done) return gate.reason ? blockOf(gate.reason) : null;
  const reason = gateFailClosed(env, input, why);
  return reason ? blockOf(reason) : null;
}

export class StdinReadError extends Error {}

export interface StopCheckResult {
  decision?: StopDecision;
  hookSpecificOutput?: HookSpecificOutput;
  reason?: string;
  systemMessage?: string;
}

export function resolveMakeTarget(
  cwd: string,
  run: SyncRunner = defaultSyncRunner,
  timeout = DEFAULT_TIMEOUT_MS,
): "check-fast" | "check" | null {
  const opts = { cwd, encoding: "utf8" as const, timeout, windowsHide: true };
  const target = (["check-fast", "check"] as const).find(
    (t) => run("make", ["-n", t], opts).status === 0,
  );
  return target ?? null;
}

export interface ChangeEligibility {
  eligible: boolean;
  fingerprint: string | null;
}

export function verifyChangeEligibility(
  cwd: string,
  run: SyncRunner = defaultSyncRunner,
  env: NodeJS.ProcessEnv = process.env,
): ChangeEligibility {
  const fp = fingerprint(cwd, run);
  if (fp === null) return { eligible: true, fingerprint: null };

  const green = lastGreen(cwd);
  if (fp === green.fp) return { eligible: false, fingerprint: fp };

  const changed = changes(cwd, green.head, run);
  if (changed?.paths.length === 0 && env.GUARD_STOP_CHECK !== "force") {
    return { eligible: false, fingerprint: fp };
  }
  if (
    changed &&
    changed.paths.length > 0 &&
    docsOnly(changed.paths, changed.rules)
  ) {
    return { eligible: false, fingerprint: fp };
  }

  return { eligible: true, fingerprint: fp };
}

export async function executeMakeCheck(
  target: "check-fast" | "check",
  cwd: string,
  fp: string | null,
  run: SyncRunner = defaultSyncRunner,
  {
    exec = run === defaultSyncRunner
      ? runDetached
      : (c, a, o) => {
          const res = run(c, a, o);
          const errCode = getErrorCode(res.error);
          return Promise.resolve({
            stdout: res.stdout,
            stderr: res.stderr,
            status: res.status,
            error: res.error,
            timedOut: errCode === "ETIMEDOUT",
          });
        },
    strain = hostStrain,
    report = () => {
      // default report ignore
    },
  }: StopCheckOptions = {},
  env: NodeJS.ProcessEnv = process.env,
): Promise<StopCheckResult | null> {
  const timeout = Number(env.GUARD_STOP_TIMEOUT_MS) || DEFAULT_TIMEOUT_MS;
  const opts = { cwd, encoding: "utf8", timeout, windowsHide: true };

  const deferred = (
    why: string,
    attrs: Record<string, unknown> = {},
  ): StopCheckResult => {
    report({ result: "deferred", target, why, ...attrs });
    return {
      systemMessage: `make ${target} deferred (${why}); it runs at the next stop. Run it before you ship.`,
    };
  };

  const strained = env.GUARD_STOP_CHECK === "force" ? null : strain(cwd);
  if (strained) return deferred(`host strained: ${strained}`);

  const unlock = lock(cwd);
  if (!unlock) return deferred("another stop check is running in this repo");

  const started = Date.now();
  let r: RunDetachedResult;
  try {
    r = await exec("make", [target], opts);
  } finally {
    unlock();
  }

  const done = (result: string): void => {
    report({ result, target, duration_ms: Date.now() - started });
  };

  if (r.status === 0) {
    if (fp) markGreen(cwd, fp, run);
    done("pass");
    return null;
  }

  if (r.timedOut || getErrorCode(r.error) === "ETIMEDOUT") {
    return deferred(
      `did not finish within ${String(Math.round(timeout / 1000))} s`,
      { duration_ms: Date.now() - started },
    );
  }

  const all = `${r.stdout}${r.stderr}`.trimEnd();
  const allLines = all.split("\n");
  const lastLine = allLines[allLines.length - 1];
  report({
    result: "fail",
    target,
    duration_ms: Date.now() - started,
    failed_target: failedTarget(all),
    last_line: scrub(lastLine),
  });

  const out = allLines.slice(-40).join("\n");
  const fallbackError =
    r.error?.message ?? `exit ${String(r.status ?? "unknown")}`;
  const reason = `make ${target} failed; fix before finishing:\n${out ? out : fallbackError}`;
  return {
    decision: "block",
    reason,
    hookSpecificOutput: { hookEventName: "Stop", decision: "block", reason },
  };
}

export async function makeCheck(
  input: HookInput,
  run: SyncRunner = defaultSyncRunner,
  opts: StopCheckOptions = {},
): Promise<StopCheckResult | null> {
  if (input.stop_hook_active || !ruleOn(process.env, "stop-check")) {
    return null;
  }
  const cwd = input.cwd ?? process.cwd();
  const timeout =
    Number(process.env.GUARD_STOP_TIMEOUT_MS) || DEFAULT_TIMEOUT_MS;
  const target = resolveMakeTarget(cwd, run, timeout);
  if (!target) return null;

  const { eligible, fingerprint: fp } = verifyChangeEligibility(
    cwd,
    run,
    process.env,
  );
  if (!eligible) return null;

  return executeMakeCheck(target, cwd, fp, run, opts);
}
