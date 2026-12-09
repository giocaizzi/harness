import type {
  GuardEnv,
  GuardRules,
  HostFacts,
  SafeFact,
  PushScanFact,
  TagFact,
  StackEarlyFact,
  StackFact,
} from "../../core/types.mjs";
import { type PermissionDecision, type HandleDeps } from "../types.mjs";
import {
  branchFacts,
  isRisky,
  pushScanFacts,
  regenFacts,
  refFacts,
  remoteDeleteFacts,
  stackEarlyFacts,
  stackEarlyTargets,
  stackFacts,
  stackTargets,
  tagFacts,
  tagTargets,
  worktreeFacts,
} from "../../core/engine.mjs";
import { runIdentified } from "../services/run-context.mjs";
import {
  startSessionSweep,
  sweepNotice,
  takeAgentNotes,
} from "../services/lifecycle.mjs";
import type { RunContext } from "../services/run-context.mjs";
import type { RuleSet } from "../../core/toggles.mjs";
import { effectiveRules } from "../../core/toggles.mjs";
import { resolve } from "node:path";
import type { ScanRunner } from "../types.mjs";

export interface CommandRunners {
  inCwd: (
    argv: readonly string[],
    cwd?: string | null,
    ms?: number,
    signal?: AbortSignal,
  ) => Promise<string | null>;
  runWith: (
    signal: AbortSignal,
  ) => (
    argv: readonly string[],
    cwd?: string | null,
    ms?: number,
  ) => Promise<string | null>;
  scan?: ScanRunner;
}

export async function pushScanLookup(
  command: string,
  rules: GuardRules,
  env: GuardEnv,
  run: CancellableRun,
  scan: ScanRunner | undefined,
  ms: number,
  signal: AbortSignal,
): Promise<Record<string, PushScanFact | undefined>> {
  return within(
    (lookupSignal) =>
      pushScanFacts(
        command,
        rules,
        runWithSignal(run, lookupSignal),
        env,
        lookupSignal,
        scan,
      ),
    ms,
    { "": { findings: [], private: [], status: "unavailable" } },
    signal,
  );
}

type CancellableRun = CommandRunners["inCwd"];

export interface StackLookups {
  early?: StackEarlyFact | null;
  stack: StackFact;
}

export function commandRunners(
  deps: HandleDeps,
  cwd: string | undefined,
  defaultRun: NonNullable<HandleDeps["run"]>,
  signal: AbortSignal,
): CommandRunners {
  const inCwd = (
    argv: readonly string[],
    dir?: string | null,
    ms?: number,
    runSignal = signal,
  ) =>
    (deps.run ?? defaultRun)(
      argv,
      dir == null ? cwd : resolve(cwd ?? ".", dir),
      ms,
      runSignal,
    );
  const runWith =
    (runSignal: AbortSignal) =>
    (argv: readonly string[], dir?: string | null, ms?: number) =>
      inCwd(argv, dir, ms, runSignal);
  const scanRunner = deps.scanRun;
  const scan =
    scanRunner === undefined
      ? undefined
      : (argv: string[], dir?: string, ms?: number, runSignal?: AbortSignal) =>
          scanRunner(
            argv,
            dir == null ? cwd : resolve(cwd ?? ".", dir),
            ms,
            runSignal,
          );
  return { inCwd, runWith, ...(scan === undefined ? {} : { scan }) };
}

export function riskyFacts(
  command: string,
  env: GuardEnv,
  rules: GuardRules,
  run: CancellableRun,
  ms: number,
  signal: AbortSignal,
): Promise<
  | [
      Record<string, SafeFact | undefined>,
      Record<string, SafeFact | undefined>,
      Record<string, boolean | undefined>,
      Record<string, SafeFact | undefined>,
      Record<string, SafeFact | undefined>,
    ]
  | null
> {
  return within(
    (lookupSignal) =>
      Promise.all([
        worktreeFacts(command, env, rules, runWithSignal(run, lookupSignal)),
        branchFacts(command, rules, runWithSignal(run, lookupSignal), env),
        regenFacts(command, env, rules, runWithSignal(run, lookupSignal)),
        refFacts(command, rules, runWithSignal(run, lookupSignal), env),
        remoteDeleteFacts(
          command,
          rules,
          runWithSignal(run, lookupSignal),
          env,
        ),
      ]),
    ms,
    null,
    signal,
  );
}

const runWithSignal =
  (run: CancellableRun, signal: AbortSignal) =>
  (argv: readonly string[], cwd?: string | null, ms?: number) =>
    run(argv, cwd, ms, signal);

const runUntil =
  (run: CancellableRun, signal: AbortSignal, deadlineAt: number) =>
  (argv: readonly string[], cwd?: string | null): Promise<string | null> => {
    const remaining = deadlineAt - Date.now();
    return remaining <= 0
      ? Promise.resolve(null)
      : run(argv, cwd, remaining, signal);
  };

export async function hostFactsWithin(
  load: NonNullable<HandleDeps["hostFacts"]>,
  cwd: string | undefined,
  ms: number,
  signal: AbortSignal,
  heavyScript: string | null,
): Promise<HostFacts> {
  type HostFactResult =
    { facts: HostFacts; ok: true } | { error: unknown; ok: false };
  const result = await within<HostFactResult>(
    (lookupSignal) =>
      Promise.resolve()
        .then(() => load(cwd, lookupSignal))
        .then(
          (facts) => ({ facts, ok: true }),
          (error: unknown) => ({ error, ok: false }),
        ),
    ms,
    { facts: {}, ok: true },
    signal,
  );
  if (!result.ok) throw result.error;
  return {
    ...result.facts,
    ...(heavyScript ? { heavyScript } : {}),
  };
}

export async function stackLookups(
  command: string,
  rules: GuardRules,
  env: GuardEnv,
  reminded: readonly string[],
  run: CancellableRun,
  maxMs: number,
  signal: AbortSignal,
): Promise<StackLookups | undefined> {
  const targets = stackTargets(command, rules, env);
  const earlyTargets = stackEarlyTargets(command, env);
  if (
    !targets.some(
      (target) => target.verb === "create" || !reminded.includes("stack"),
    ) &&
    !earlyTargets.length
  )
    return undefined;
  const budget = Math.max(0, maxMs);
  const deadlineAt = Date.now() + budget;
  const stack = await within(
    (lookupSignal) =>
      stackFacts(command, rules, runUntil(run, lookupSignal, deadlineAt), env),
    budget,
    {},
    signal,
  );
  const early =
    earlyTargets.length > 0
      ? await within(
          (lookupSignal) =>
            stackEarlyFacts(
              command,
              runUntil(run, lookupSignal, deadlineAt),
              env,
              (key) => reminded.includes(key),
            ),
          Math.max(0, deadlineAt - Date.now()),
          null,
          signal,
        )
      : undefined;
  return { stack, ...(early === undefined ? {} : { early }) };
}

export async function tagLookup(
  command: string,
  rules: GuardRules,
  env: GuardEnv,
  run: CancellableRun,
  ms: number,
  signal: AbortSignal,
): Promise<Record<string, TagFact | undefined> | undefined> {
  if (
    !tagTargets(command, rules, env).some(
      (target) => !target.name.startsWith("<"),
    )
  )
    return undefined;
  return (
    (await within(
      (lookupSignal) =>
        tagFacts(command, rules, runWithSignal(run, lookupSignal), env),
      ms,
      null,
      signal,
    )) ?? {}
  );
}

export const hostAttrs = (host: HostFacts): Record<string, unknown> => ({
  load1: host.load1,
  cpu_percent: host.cpuPercent,
  free_gb: host.freeGb,
});

export interface HandleResult {
  code?: number;
  stderr?: string;
  stdout?: string;
}

export const preToolUse = (
  decision: PermissionDecision,
  reason?: string,
  harness?: string,
): HandleResult => {
  if (harness === "antigravity") {
    return {
      stdout: JSON.stringify({ decision, ...(reason ? { reason } : {}) }),
    };
  }
  return {
    stdout: JSON.stringify({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: decision,
        permissionDecisionReason: reason,
      },
    }),
  };
};

// Risky for the crash fallback: also a lease push, which is risky only through facts the crashed engine did not judge.
export const crashRisky = (command: string, rules: GuardRules) =>
  isRisky(command, rules) || command.includes("--force-w");

// The answer when guard itself crashed: a PreToolUse in a run is denied (a crash must not let a tool call through), in
// every mode; the manifest variable counts as set when defined, even blank, as the loader reads it. Anything else is
// allowed.
export function crashResult(
  input: { hook_event_name?: string },
  env: Readonly<Record<string, string | undefined>>,
  harness?: string,
): HandleResult {
  return input.hook_event_name === "PreToolUse" && runIdentified(env)
    ? preToolUse(
        "deny",
        "The command guard failed in a registered run, so this tool call was not run.",
        harness,
      )
    : {};
}

export const note = (context: string, notice?: string): HandleResult => ({
  stdout: JSON.stringify({
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      additionalContext: context,
    },
    ...(notice ? { systemMessage: notice } : {}),
  }),
});

export const fire = (
  deps: {
    emit?: (
      event: string,
      attrs: Record<string, unknown>,
      cwd?: string,
    ) => Promise<void> | void;
  },
  event: string,
  attrs: Record<string, unknown>,
  cwd?: string,
): void => {
  try {
    Promise.resolve(deps.emit?.(event, attrs, cwd)).catch(() => {
      /* ignore */
    });
  } catch {
    // a failed record changes nothing
  }
};

export const within = <T,>(
  work: (signal: AbortSignal) => Promise<T>,
  ms: number,
  fallback: T,
  parentSignal?: AbortSignal,
): Promise<T> =>
  new Promise((res) => {
    const controller = new AbortController();
    const signal = parentSignal
      ? AbortSignal.any([parentSignal, controller.signal])
      : controller.signal;
    let settled = false;
    const finish = (value: T): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      parentSignal?.removeEventListener("abort", onParentAbort);
      res(value);
    };
    const onParentAbort = (): void => {
      controller.abort();
      finish(fallback);
    };
    const timer = setTimeout(
      () => {
        controller.abort();
        finish(fallback);
      },
      Math.max(0, ms),
    );
    if (parentSignal?.aborted) {
      onParentAbort();
      return;
    }
    parentSignal?.addEventListener("abort", onParentAbort, { once: true });
    if (ms <= 0) {
      controller.abort();
      finish(fallback);
      return;
    }
    Promise.resolve()
      .then(() => work(signal))
      .then(
        (value) => {
          finish(value);
        },
        () => {
          controller.abort();
          finish(fallback);
        },
      );
  });

// The lifecycle functions (hooks/lifecycle.mjs) a test replaces with fakes through `deps.lifecycle`.
export interface LifecycleHooks {
  startSessionSweep: typeof startSessionSweep;
  sweepNotice: typeof sweepNotice;
  takeAgentNotes: typeof takeAgentNotes;
}
export type GuardDeps = HandleDeps & { lifecycle?: Partial<LifecycleHooks> };
export const lifecycleOf = (deps: GuardDeps): LifecycleHooks => ({
  startSessionSweep,
  sweepNotice,
  takeAgentNotes,
  ...deps.lifecycle,
});

// One deadline per command for every fact it gathers, kept under the 30 s PreToolUse timeout in hooks.json: the push
// scan runs first with up to SCAN_MS, and the other lookups get what is left.
export const TOTAL_MS = 24_000;
export const SCAN_MS = 20_000;
// An off switch the hook's env sets, else the process's (a test run exports GUARD_PUSH_SCAN and GUARD_LIFECYCLE off).
const flag = (
  deps: { env?: Record<string, string | undefined> },
  name: string,
) => deps.env?.[name] ?? process.env[name] ?? "";
// Which rules run for this call: GUARD_RULES and each rule's older switch from the hook's environment (the process's
// for the switches a test run exports), with the capabilities a registered run requires kept on (core/toggles).
export const togglesOf = (
  deps: { env?: Record<string, string | undefined> },
  ctx: RunContext,
): RuleSet =>
  effectiveRules(
    {
      ...deps.env,
      GUARD_PUSH_SCAN: flag(deps, "GUARD_PUSH_SCAN"),
      GUARD_LIFECYCLE: flag(deps, "GUARD_LIFECYCLE"),
    },
    ctx.state === "registered" ? ctx.registration.requires : [],
  );
export const ALLOW_SAMPLE = 10;
export const PREVIEW_MS = 3_000;
export const STACK_MS = 5_000;
export const ON = /^(1|true|on)$/i;
