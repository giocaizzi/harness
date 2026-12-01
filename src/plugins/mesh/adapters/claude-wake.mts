// Claude Code's wake: an `asyncRewake` command hook. Claude runs it in the background and, when it exits with code 2,
// wakes the session (idle included) and shows its stderr to the model as a system reminder. So the hook process is the
// watcher: it holds the session's wake lock, watches the inbox, and on direct mail it drains the mail, prints it on
// stderr and exits 2. It exits 0 without a word when it is not needed (another watcher holds the lock, waking is
// off, the session holds or refuses mail), when the session ends, and before Claude's hook timeout kills it.
//
// Each firing is a new process, so the hook is registered on SessionStart (arm), UserPromptSubmit and Stop (re-arm
// after a wake or a timeout); the lock keeps one watcher per session, and a re-arm while one runs exits at once.
// Only Claude Code wakes this way: Copilot CLI and VS Code read the same hooks.json but have no `asyncRewake` and
// would wait on the hook, so for any other harness the hook returns at once.

import { isLive } from "../core/liveness.mjs";
import { isRecord } from "../core/schema.mjs";
import { SCHEMA_VERSION } from "../core/types.mjs";
import { wakeCapsFrom, wakeEnabled } from "../core/wake.mjs";
import { pidAnswers } from "../runtime/process.mjs";
import { Waker, type WakerOptions } from "../runtime/waker.mjs";
import { harnessOf, sessionOf, type CommandHost } from "./command.mjs";

/**
 * "claude" only when this firing is positively Claude Code: `--harness=claude`, or Claude's own `CLAUDE_PLUGIN_DATA`
 * without Copilot CLI's variable. `harnessOf` falls back to Claude when nothing is set, which is right for the
 * command hook but not here: an undetected Copilot CLI or VS Code would wait on a watcher it cannot be woken by.
 */
export function wakeHarness(
  argv: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
): "claude" | null {
  if (harnessOf(argv, env) !== "claude") return null;
  const flagged = argv.some((arg) => arg.toLowerCase() === "--harness=claude");
  return flagged || env.CLAUDE_PLUGIN_DATA !== undefined ? "claude" : null;
}

/** The `timeout` of the wake hooks in hooks.json, in seconds; Claude enforces it on an `asyncRewake` hook. */
export const WAKE_HOOK_TIMEOUT_S = 86_400;

/** How long a watcher watches: a minute short of the timeout, so it leaves on its own instead of being killed. */
export const WAKE_WATCH_MS = (WAKE_HOOK_TIMEOUT_S - 60) * 1000;

export interface WakeHookResult {
  /** 2 wakes the session with `stderr`; 0 says nothing. */
  code: 0 | 2;
  stderr: string;
}

export interface WakeHookDeps {
  env: Readonly<Record<string, string | undefined>>;
  /** This watcher's own pid, the lock holder. */
  selfPid: number;
  watchMs?: number;
  /** Lets the entry stop the watcher on a signal (the lock is released on the way out). */
  onSignal?: (stop: () => void) => void;
  waker?: Pick<WakerOptions, "watch" | "pollMs" | "debounceMs" | "now">;
}

const QUIET: WakeHookResult = { code: 0, stderr: "" };

/** Run one firing of the wake hook. Resolves when the watcher leaves; never rejects. */
export function runWakeHook(
  host: CommandHost,
  harness: string,
  raw: unknown,
  deps: WakeHookDeps,
): Promise<WakeHookResult> {
  try {
    if (harness !== "claude" || !wakeEnabled(deps.env)) {
      return Promise.resolve(QUIET);
    }
    const session = sessionOf(host, harness, isRecord(raw) ? raw : {});
    // The synchronous SessionStart hook may not have registered the session yet: enrolling is idempotent.
    if (!host.mesh.hasSession(session.id)) session.enrol();
    const entry = host.store.readEntry(session.id);
    if (entry?.inbound !== "accept") return Promise.resolve(QUIET);
    const taken = host.store.lockWake(
      session.id,
      {
        version: SCHEMA_VERSION,
        pid: deps.selfPid,
        pidStartedAt: host.probe(deps.selfPid).startedAt,
      },
      (lock) => isLive(lock, host.probe(lock.pid)),
    );
    if (!taken) return Promise.resolve(QUIET);
    return watch(host, session.id, entry.pid, deps);
  } catch {
    return Promise.resolve(QUIET);
  }
}

function watch(
  host: CommandHost,
  id: string,
  harnessPid: number,
  deps: WakeHookDeps,
): Promise<WakeHookResult> {
  return new Promise((resolve) => {
    let result = QUIET;
    const waker = new Waker({
      ...deps.waker,
      mesh: host.mesh,
      store: host.store,
      id,
      caps: wakeCapsFrom(deps.env),
      once: true,
      keepAlive: true,
      alive: () => host.mesh.hasSession(id) && pidAnswers(harnessPid),
      deliver: (text) => {
        result = { code: 2, stderr: text };
      },
      onStop: () => {
        clearTimeout(deadline);
        try {
          host.store.unlockWake(id, deps.selfPid);
        } catch {
          // a stale lock is replaced by the next watcher
        }
        resolve(result);
      },
    });
    // Declared after the waker but before `start`, the only call that can reach `onStop`.
    const deadline = setTimeout(() => {
      waker.stop();
    }, deps.watchMs ?? WAKE_WATCH_MS);
    deps.onSignal?.(() => {
      waker.stop();
    });
    waker.start();
  });
}
