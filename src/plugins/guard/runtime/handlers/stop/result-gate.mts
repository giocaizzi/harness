import {
  defaultSyncRunner,
  getErrorCode,
  sha,
  type SyncRunner,
} from "./runner.mjs";
import {
  constants,
  openSync,
  fstatSync,
  readFileSync,
  closeSync,
  mkdirSync,
  writeFileSync,
  renameSync,
  rmSync,
  realpathSync,
} from "node:fs";
import type { PrepareOptions, Prepared } from "../../services/checker.mjs";
import type { RegistrationCache } from "../../services/registration-loader.mjs";
import { type HookInput, isRecord } from "../../types.mjs";
import type { RunContext } from "../../services/run-context.mjs";
import { pluginDataDir, readDataFile } from "../../services/data.mjs";
import {
  runContext,
  runIdentified,
  denyReason,
} from "../../services/run-context.mjs";
import { ruleOn } from "../../../core/toggles.mjs";
import { scrub } from "../../services/telemetry.mjs";
import {
  join,
  dirname,
  basename,
  relative,
  sep,
  isAbsolute,
  resolve,
} from "node:path";
import { randomBytes } from "node:crypto";
import { prepareChecker, runChecker } from "../../services/checker.mjs";
import { resultFile } from "../../../core/registration.mjs";
import { coreErrors, couldNotRun, report } from "../../../core/result.mjs";

const RESULT_GATE_MAX = 2;
const RESULT_MAX_BYTES = 1024 * 1024;
const COUNTER_MAX_BYTES = 64;

class ResultReadError extends Error {}

// A file's text: only a regular file up to `maxBytes`. Opened non-blocking and checked through the descriptor, so a
// FIFO or a device (the agent can plant one) is an error, never a read that hangs the hook.
function readRegularFile(
  file: string,
  maxBytes: number,
  tooLarge: string,
): string {
  // O_NONBLOCK does not exist on Windows
  const nonBlock = (constants as { O_NONBLOCK?: number }).O_NONBLOCK ?? 0;
  const fd = openSync(file, constants.O_RDONLY | nonBlock);
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) throw new ResultReadError("not a regular file");
    if (st.size > maxBytes) throw new ResultReadError(tooLarge);
    return readFileSync(fd, "utf8");
  } finally {
    closeSync(fd);
  }
}

const readResultFile = (file: string): string =>
  readRegularFile(file, RESULT_MAX_BYTES, "too large (over 1 MiB)");

const SUBAGENT_HINT =
  "A subagent ignores this and ends its turn: the main session writes the file.";
const DEFAULT_HINT = "Fix the result file until it passes the core check.";
const STRICT_HINT =
  "Fix the result file until it passes the core check and the runner's checker; never edit the checker.";

export interface CheckerOpts extends PrepareOptions {
  cache?: RegistrationCache;
  dataDir?: string;
  // True for a host that runs the hook in its own process (opencode, pi): a stop with no session id is then keyed on
  // that process id. Unset, the hook is a command run by the harness, keyed on its parent process id.
  inProcess?: boolean;
  timeoutMs?: number;
}

// A payload that is not a plain object counts as an empty one.
export const plainInput = (v: unknown): HookInput =>
  v !== null && typeof v === "object" && !Array.isArray(v) ? v : {};

// A subagent's stop is never held: the main session owns the run.
export const isSubagentStop = (input: HookInput): boolean =>
  Boolean(input.agent_id) ||
  /^subagentstop$/i.test(input.hook_event_name ?? "");

// The run's context for this stop, and the PrepareOptions part of `opts` that vets the manifest and its checker.
function stopContext(
  env: NodeJS.ProcessEnv,
  input: HookInput,
  opts: CheckerOpts,
): { ctx: RunContext; dataDir: string } {
  const dataDir = opts.dataDir ?? pluginDataDir(env);
  // the probes in `opts` are the PrepareOptions; its other keys are not read by the vetting
  const ctx = runContext(env, {
    dataDir,
    sessionId: input.session_id,
    cache: opts.cache,
    vet: opts,
  });
  // The data dir is writable by the agent, so the pin carries no weight at stop: when only the pin failed the
  // registration, load it again without the pin. The env and the manifest (vetted as ever) are the authority.
  if (ctx.state === "deny" && ctx.pin) {
    return {
      ctx: runContext(env, { cache: opts.cache, vet: opts }),
      dataDir,
    };
  }
  return { ctx, dataDir };
}

// The gate never fails open once a registered run names a checker (strict) or runs unattended: the block reason for
// a stop whose check could not be made, or null for an attended run with no named checker, an exempt stop, a gate
// switched off or no run. A failed registration blocks whatever the switch says.
export function gateFailClosed(
  env: NodeJS.ProcessEnv,
  input: HookInput,
  why: string,
  opts: CheckerOpts = {},
): string | null {
  try {
    const raw = plainInput(input);
    if (isSubagentStop(raw)) return null;
    const { ctx } = stopContext(env, raw, opts);
    if (ctx.state === "deny") {
      return cappedRegistrationBlock(ctx, raw, opts)?.reason ?? null;
    }
    if (ctx.state === "none") return null;
    const result = ctx.registration.result;
    if (!ruleOn(env, "result-gate", ctx.registration.requires) || !result)
      return null;
    const strict = result.checker !== undefined;
    if (!(strict || ctx.mode === "unattended")) return null;
    const shown = scrub(why).slice(0, 200);
    return strict
      ? `Run result gate: could not check the result for run ${ctx.runId} (${shown}); the registration names a result checker, so the stop stays blocked.`
      : `Run result gate: could not check the result for run ${ctx.runId} (${shown}); an unattended run never fails open, so the stop stays blocked.`;
  } catch {
    // the gate's own failure must not open a run
    try {
      const raw = plainInput(input);
      return !isSubagentStop(raw) && runIdentified(env)
        ? "Run result gate: could not check the result for this run (internal error); the stop stays blocked."
        : null;
    } catch {
      return null;
    }
  }
}

// The block counter, one file per run: the only place it is read or written.
const blockFile = (runId: string): string =>
  join(pluginDataDir(), "result-gate", `${sha(runId).slice(0, 16)}.txt`);

// The count so far: only a regular, single-link file of at most 64 bytes holding 1-9 digits, opened without following
// a symlink, counts. Everything else (missing, empty, garbage, a FIFO, a directory, a symlink, a hardlink, an
// unreadable path) is 0, so the write below replaces it and the block is counted.
function blockCount(runId: string): number {
  const text = readDataFile(blockFile(runId), COUNTER_MAX_BYTES, {
    singleLink: true,
  });
  const n = text?.trim() ?? "";
  return /^\d{1,9}$/.test(n) ? Number(n) : 0;
}

// Records one more block and returns the new count. Written to a temp file and renamed over the counter, so whatever
// sits at the counter path (a FIFO, a symlink) is replaced, never written through.
function bumpBlocks(runId: string): number {
  const n = blockCount(runId) + 1;
  const file = blockFile(runId);
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${String(process.pid)}.${randomBytes(4).toString("hex")}.tmp`;
  try {
    writeFileSync(tmp, String(n), { flag: "wx" });
    renameSync(tmp, file);
  } catch (e: unknown) {
    rmSync(tmp, { force: true });
    throw e;
  }
  return n;
}

// The registration-deny cap key: the session id when the host sends one. Without one, the cwd plus a process id that
// is stable for the session: the parent's for a command hook (the harness when its shell execs the command), whose own pid is new on every stop; this
// process's for an in-process host (`inProcess`).
function registrationKey(input: HookInput, opts: CheckerOpts = {}): string {
  if (input.session_id) return input.session_id;
  const pid = opts.inProcess ? process.pid : process.ppid;
  return `${input.cwd ?? process.cwd()}:${String(pid)}`;
}

// A failed registration blocks the stop at most RESULT_GATE_MAX times per key: the agent cannot fix it and every tool
// call is already denied, so an uncapped block would only loop the session. Null once capped. A counter that cannot
// be written still blocks.
function cappedRegistrationBlock(
  ctx: Extract<RunContext, { state: "deny" }>,
  input: HookInput,
  opts: CheckerOpts = {},
): { reason: string; n: number } | null {
  const key = `registration:${registrationKey(input, opts)}`;
  if (blockCount(key) >= RESULT_GATE_MAX) return null;
  let n = blockCount(key) + 1;
  try {
    n = bumpBlocks(key);
  } catch {
    // a counter that cannot be written still blocks
  }
  return {
    reason: `${denyReason(ctx, "stop")} (block ${String(n)} of ${String(RESULT_GATE_MAX)})`,
    n,
  };
}

// No result file path segment may be a git directory under any spelling a filesystem folds onto it: trailing dots and
// spaces (Windows), case (macOS, Windows) and 8.3 short names.
const GIT_SEGMENT = /^(\.git(hub)?|git(hub)?~\d+)$/i;

// The real path of `rel` under `root`: symlinks resolved through the nearest existing ancestor, the missing rest
// appended. Throws when it leaves the repo or goes under .git or .github.
function resolveResultFile(root: string, rel: string): string {
  const realRoot = realpathSync(root);
  let existing = join(root, rel);
  const rest: string[] = [];
  let real: string;
  for (;;) {
    try {
      real = realpathSync(existing);
      break;
    } catch (e: unknown) {
      const code = getErrorCode(e);
      const up = dirname(existing);
      if ((code !== "ENOENT" && code !== "ENOTDIR") || up === existing) throw e;
      rest.unshift(basename(existing));
      existing = up;
    }
  }
  const resolved = join(real, ...rest);
  const inside = relative(realRoot, resolved);
  if (inside === ".." || inside.startsWith(`..${sep}`) || isAbsolute(inside)) {
    throw new Error("result file resolves outside the repo");
  }
  if (
    inside.split(sep).some((seg) => GIT_SEGMENT.test(seg.replace(/[. ]+$/, "")))
  ) {
    throw new Error("result file resolves under .git or .github");
  }
  return resolved;
}

export async function resultGate(
  input: HookInput,
  run: SyncRunner = defaultSyncRunner,
  env: NodeJS.ProcessEnv = process.env,
  onEvent: (attrs: Record<string, unknown>) => void = () => {
    // default event ignore
  },
  checkerOpts: CheckerOpts = {},
): Promise<string | null> {
  const event = (result: string, attrs: Record<string, unknown> = {}): void => {
    onEvent({ result, target: "result-gate", ...attrs });
  };
  const payload = plainInput(input);
  if (isSubagentStop(payload)) return null;

  try {
    const { ctx } = stopContext(env, payload, checkerOpts);
    if (ctx.state === "deny") {
      // Not switched off by GUARD_RESULT_GATE. Capped like result errors, per session: the agent cannot fix a
      // registration and every tool call guard sees is already denied, so an uncapped block would only loop the session.
      const blocked = cappedRegistrationBlock(ctx, payload, checkerOpts);
      if (blocked === null) {
        event("capped", { rule: ctx.rule });
        return null;
      }
      event("registration", { rule: ctx.rule, blocks: blocked.n });
      return blocked.reason;
    }
    if (ctx.state === "none") return null;
    const { registration, runId } = ctx;
    const spec = registration.result;
    if (!ruleOn(env, "result-gate", registration.requires) || !spec)
      return null;
    const cwd = payload.cwd ?? process.cwd();
    const strict = spec.checker !== undefined;
    const runtime = ctx.mode === "unattended";
    const mode = ctx.mode;

    // Resolved once, before the result is read.
    const checker: Prepared | null =
      spec.checker === undefined
        ? null
        : prepareChecker(spec.checker, {
            ...checkerOpts,
            trust: ctx.trust,
            checkerSha256: spec.checker_sha256,
          });
    const checkerShown = checker?.shown ?? "";

    const git = run(
      "git",
      ["rev-parse", "--path-format=absolute", "--git-common-dir"],
      { cwd, encoding: "utf8", windowsHide: true },
    );
    if (git.status !== 0 || !git.stdout.trim()) {
      if (strict || runtime) throw new Error("git rev-parse failed");
      return null;
    }
    const root = dirname(git.stdout.trim());
    const template = resultFile(spec.file, {
      run_id: runId,
      ticket_number: ctx.ticketNumber,
    });
    if ("why" in template) throw new Error(template.why);
    const file = resolveResultFile(root, template.path);

    let errors: string[] = [];
    let parsed: unknown;
    let parsedOk = false;
    const coreEnv: Record<string, string | undefined> = runtime
      ? {
          AGENT_RUN_ID: runId,
          ...(ctx.ticket ? { AGENT_RUN_TICKET: ctx.ticket } : {}),
        }
      : {};
    const checkEnv: Record<string, string | undefined> = runtime
      ? {
          ...env,
          ...(ctx.runFile ? { AGENT_RUN_FILE: resolve(cwd, ctx.runFile) } : {}),
        }
      : {};
    try {
      const content = readResultFile(file).replace(/^\uFEFF/, "");
      parsed = JSON.parse(content);
      parsedOk = true;
    } catch (e: unknown) {
      if (!runtime) return null;
      const err = isRecord(e) ? e : {};
      const errCode = getErrorCode(e);
      const errMsg = typeof err.message === "string" ? err.message : undefined;
      errors = [
        e instanceof ResultReadError
          ? e.message
          : errCode === "ENOENT"
            ? "no such file"
            : e instanceof SyntaxError
              ? `not valid JSON (${errMsg ?? ""})`
              : `cannot read (${errCode ?? errMsg ?? ""})`,
      ];
    }
    if (parsedOk) {
      if (
        !runtime &&
        (parsed === null ||
          typeof parsed !== "object" ||
          (parsed as { run_id?: unknown }).run_id !== runId)
      ) {
        return null;
      }
      errors = coreErrors(parsed, coreEnv);
    }

    // The checker can only add errors: the core ones always stay.
    if (checker && "why" in checker) {
      errors.push(...couldNotRun(checkerShown, checker.why));
    } else if (checker && parsedOk) {
      const r = await runChecker(checker.path, parsed, checkEnv, {
        source: checker.source,
        timeoutMs: checkerOpts.timeoutMs,
      });
      errors.push(
        ...("errors" in r ? r.errors : couldNotRun(checkerShown, r.why)),
      );
    }
    errors = [...new Set(errors)];

    if (!errors.length) return null;
    const blocks = blockCount(runId);
    // An unattended run is never released on a count: the counter lives in agent-writable state, so only a passing
    // result (or the runner's timeout) ends the block. Attended and unregistered sessions keep the cap.
    if (!strict && !runtime && blocks >= RESULT_GATE_MAX) {
      event("capped", { mode });
      return null;
    }
    const n = bumpBlocks(runId);
    event("block", { mode, blocks: n });
    const head = strict
      ? `Run result gate (block ${String(n)}; the registration names a result checker, so the stop stays blocked until the result passes)`
      : runtime
        ? `Run result gate (block ${String(n)}; an unattended run's stop stays blocked until the result passes)`
        : `Run result gate (block ${String(n)} of ${String(RESULT_GATE_MAX)})`;
    return [
      `${head}: ${file} is not a valid result for run ${runId}:`,
      ...report(errors),
      spec.hint ?? (strict ? STRICT_HINT : DEFAULT_HINT),
      SUBAGENT_HINT,
    ].join("\n");
  } catch (e: unknown) {
    const err =
      typeof e === "object" && e !== null && "message" in e
        ? (e as { message: string }).message
        : String(e);
    event("error", { why: scrub(err).slice(0, 200) });
    return gateFailClosed(env, input, err, checkerOpts);
  }
}
