import { type StoredSessionState } from "../services/session-store.mjs";
import {
  ALLOW_SAMPLE,
  ON,
  PREVIEW_MS,
  SCAN_MS,
  STACK_MS,
  TOTAL_MS,
  crashRisky,
  commandRunners,
  hostFactsWithin,
  pushScanLookup,
  riskyFacts,
  stackLookups,
  tagLookup,
  fire,
  hostAttrs,
  note,
  preToolUse,
  togglesOf,
  type HandleResult,
  within,
} from "./respond.mjs";
import {
  existingDirs,
  hostFacts,
  isReadableFile,
  protectFacts,
  pythonManager,
  readText,
  run,
} from "../services/host-facts.mjs";
import { inWorkTree } from "./on-stale.mjs";
import { type HookInput, type HandleDeps, isRecord } from "../types.mjs";
import type { RunContext } from "../services/run-context.mjs";
import {
  unattendedSet,
  isHeavy,
  pushFacts,
  isRisky,
  prBatchFacts,
  deniedBy,
  deniedDir,
  hostJudged,
  evaluateCommand,
  cmdClass,
  previewCommand,
  withPreview,
  pureRead,
} from "../../core/engine.mjs";
import { hostCaps } from "../../core/host.mjs";
import { rules } from "../../core/rules.mjs";
import type {
  GuardEnv,
  SafeFact,
  PrBatchFact,
  PushScanFact,
  PushFact,
  StackFact,
  StackEarlyFact,
  TagFact,
} from "../../core/types.mjs";
import { join, resolve } from "node:path";
import { devToolsFile } from "../services/lifecycle.mjs";
import { PLUGIN_ROOT } from "../services/plugin-root.mjs";
import { runFacts } from "../services/run-context.mjs";
import { appendDecision, commandHash } from "../services/telemetry.mjs";

export async function onShell(
  input: HookInput,
  state: StoredSessionState,
  deps: HandleDeps,
  ctx: RunContext,
): Promise<HandleResult> {
  const rawCommand = isRecord(input.tool_input)
    ? input.tool_input.command
    : undefined;
  const command = typeof rawCommand === "string" ? rawCommand : "";
  if (!command) return {};
  const set = unattendedSet(command);
  const fromEnv = ON.test(deps.env?.GUARD_UNATTENDED ?? "");
  const unattended = fromEnv || (set ?? state.unattended) === true;
  const toggles = togglesOf(deps, ctx);
  const startedAt = Date.now();
  const deadline = Math.min(
    deps.deadlineAt ?? startedAt + TOTAL_MS,
    startedAt + (deps.factsMs ?? TOTAL_MS),
  );
  const left = () => Math.max(0, deadline - Date.now());
  const rootSignal =
    deps.signal ?? AbortSignal.timeout(Math.max(0, deadline - Date.now()));
  const {
    inCwd,
    runWith,
    scan: scanWith,
  } = commandRunners(deps, input.cwd, run, rootSignal);

  try {
    const caps = hostCaps(deps.env, rules.host);
    const hostOff = !toggles.host;
    const heavy = !hostOff && isHeavy(command, rules);
    // dev-tools' heavy wrapper beside this plugin, named in the host deny (#437).
    const heavyScript = heavy
      ? devToolsFile(
          deps.pluginRoot ?? PLUGIN_ROOT,
          input.cwd ?? process.cwd(),
          join(
            "skills",
            "host-hygiene",
            "scripts",
            process.platform === "win32" ? "heavy.ps1" : "heavy.sh",
          ),
        )
      : null;
    const host = heavy
      ? await hostFactsWithin(
          deps.hostFacts ?? hostFacts,
          input.cwd,
          left(),
          rootSignal,
          heavyScript,
        )
      : {};
    let unfinished = false;
    const envObj: GuardEnv = {
      TMPDIR: deps.env?.TMPDIR,
      TEMP: deps.env?.TEMP,
      TMP: deps.env?.TMP,
      HOME: deps.env?.HOME ?? deps.env?.USERPROFILE,
    };
    envObj.dirs = existingDirs(command, envObj, input.cwd);
    const privateConfig = deps.env?.GITLEAKS_PRIVATE_CONFIG;
    if (privateConfig && isReadableFile(privateConfig))
      envObj.GITLEAKS_PRIVATE_CONFIG = privateConfig;

    interface ShellFacts {
      branches?: Record<string, SafeFact | undefined>;
      env: GuardEnv;
      python?: string | null;
      prBatch?: Record<string, PrBatchFact | undefined>;
      pushScan?: Record<string, PushScanFact | undefined>;
      pushes?: Record<string, PushFact | undefined>;
      refs?: Record<string, SafeFact | undefined>;
      remoteDeletes?: Record<string, SafeFact | undefined>;
      regenerable?: Record<string, boolean | undefined>;
      stack?: StackFact | null;
      early?: StackEarlyFact | null;
      tags?: Record<string, TagFact | undefined>;
      worktrees?: Record<string, SafeFact | undefined>;
    }
    const facts: ShellFacts = { env: envObj };

    // Every push is scanned for secrets first; a scan that cannot finish in its budget asks (unavailable).
    if (
      toggles["push-scan"] &&
      rules.pushScan &&
      new RegExp(rules.pushScan.match, "i").test(command)
    ) {
      facts.pushScan = await pushScanLookup(
        command,
        rules,
        facts.env,
        inCwd,
        scanWith,
        Math.min(SCAN_MS, left()),
        rootSignal,
      );
    }

    // A bare lease push is no risky match by itself: its facts are gathered for it, and none (timeout) asks. Started
    // with the risky lookups so both share one budget, keeping the hook under its timeout.
    const pushing =
      toggles.risky && command.includes("--force-w")
        ? within(
            (signal) => pushFacts(command, rules, runWith(signal), facts.env),
            left(),
            null,
            rootSignal,
          )
        : null;

    if (toggles.risky && isRisky(command, rules)) {
      const gathered = await riskyFacts(
        command,
        facts.env,
        rules,
        inCwd,
        left(),
        rootSignal,
      );
      if (gathered) {
        [
          facts.worktrees,
          facts.branches,
          facts.regenerable,
          facts.refs,
          facts.remoteDeletes,
        ] = gathered;
      } else {
        unfinished = true;
      }
    }

    if (pushing) facts.pushes = (await pushing) ?? {};

    // Stack facts come first: a create on a branch that builds on an open PR is denied before the pr-batch check.
    if (toggles["stack-hint"]) {
      const stack = await stackLookups(
        command,
        rules,
        facts.env,
        state.reminded,
        inCwd,
        Math.min(deps.factsMs ?? STACK_MS, left()),
        rootSignal,
      );
      if (stack) {
        facts.stack = stack.stack;
        if ("early" in stack) facts.early = stack.early;
      }
    }

    // A new PR that overlaps another open PR of the author: reads fail open.
    if (
      toggles["pr-batch"] &&
      rules.prBatch &&
      new RegExp(rules.prBatch.match, "i").test(command)
    ) {
      facts.prBatch = await within(
        (signal) =>
          prBatchFacts(
            command,
            rules,
            runWith(signal),
            facts.env,
            (path, cwd) =>
              readText(resolve(input.cwd ?? ".", cwd ?? ".", path)),
          ),
        left(),
        {},
        rootSignal,
      );
    }

    const tags = await tagLookup(
      command,
      rules,
      facts.env,
      inCwd,
      left(),
      rootSignal,
    );
    if (tags !== undefined) facts.tags = tags;

    if (deniedBy(command, rules, toggles)?.when) {
      const dir = deniedDir(command, rules, facts.env);
      facts.python = (deps.pythonManager ?? pythonManager)(
        dir ? resolve(input.cwd ?? ".", dir) : input.cwd,
      );
    }

    const permissionMode = input.permission_mode;
    const held =
      permissionMode === "auto"
        ? ["read", "edit"].filter((r) => !state.reminded.includes(r))
        : [];
    const reminded = new Set([...state.reminded, ...held]);
    const judged = !hostOff && hostJudged(command, rules, reminded);

    const d = evaluateCommand({
      command,
      loadedSkills: new Set(state.loaded),
      state: { reminded },
      host,
      readTool: deps.readTool ?? true,
      ...facts,
      toggles,
      run:
        ctx.state === "registered"
          ? runFacts(ctx, protectFacts(input.cwd))
          : null,
      rules: {
        ...rules,
        host: {
          ...rules.host,
          loadCap: caps.loadCap,
          cpuPercentCap: caps.cpuPercentCap,
          freeFloorGb: caps.freeFloorGb,
        },
      },
    });
    state.reminded = [...reminded].filter((r) => !held.includes(r));

    if (unfinished) {
      if (d.action === "allow") d.action = "ask";
      d.reason = `${d.reason ?? ""}\nChecks unfinished: the worktree, branch and build-output lookups ran out of time, so a safe case could not be shown.`;
    }

    const report = (action: string, via?: string): void => {
      appendDecision(deps.env, {
        decision: action,
        rule: d.rule,
        cmd_hash: commandHash(command),
      });
      fire(
        deps,
        "guard.decision",
        {
          rule: d.rule,
          action,
          via,
          cmd_class: cmdClass(d.rule, command),
          tool: input.tool_name ?? "",
          session_id: input.session_id,
          tool_use_id: input.tool_use_id,
          cmd_hash: commandHash(command),
          ...(d.rule === "host" ? hostAttrs(host) : {}),
          ...d.attrs,
        },
        input.cwd,
      );
    };

    const allowed = (via?: string): void => {
      if (!judged && (deps.random ?? Math.random)() * ALLOW_SAMPLE >= 1) return;
      const sampled = judged
        ? {
            rule: "host",
            sample_rate: 1,
            cmd_class: "host",
            ...hostAttrs(host),
          }
        : {
            rule: d.rule,
            sample_rate: ALLOW_SAMPLE,
            cmd_class: cmdClass(null, command),
          };
      fire(
        deps,
        "guard.decision",
        {
          action: "allow",
          via,
          ...sampled,
          tool: input.tool_name ?? "",
          session_id: input.session_id,
          tool_use_id: input.tool_use_id,
          cmd_hash: commandHash(command),
        },
        input.cwd,
      );
    };

    if (d.prBatch) {
      fire(
        deps,
        "guard.decision",
        {
          rule: "pr-batch",
          action: "allow",
          reason: d.prBatch,
          cmd_class: "hint",
          tool: input.tool_name ?? "",
          session_id: input.session_id,
          tool_use_id: input.tool_use_id,
          cmd_hash: commandHash(command),
        },
        input.cwd,
      );
    }

    if (d.remind) {
      fire(
        deps,
        "guard.reminder",
        {
          rule: d.rule,
          cmd_class: cmdClass(d.rule, command),
          tool: input.tool_name ?? "",
          session_id: input.session_id,
          tool_use_id: input.tool_use_id,
        },
        input.cwd,
      );
    }

    if (d.action === "deny") {
      report("deny", d.split ? "split" : undefined);
      return preToolUse("deny", d.reason, deps.harness);
    }

    if (d.action === "ask" && unattended) {
      report("deny", "unattended");
      const source = fromEnv
        ? ""
        : " It was switched on by a command in this session; `export GUARD_UNATTENDED=0` (PowerShell: `$env:GUARD_UNATTENDED='0'`) turns it off.";
      return preToolUse(
        "deny",
        `${d.reason ?? ""}\nUnattended run (GUARD_UNATTENDED): nobody can confirm this, so the command was not run. Pick another approach, or leave it for the user.${source}`,
        deps.harness,
      );
    }

    if (d.action === "ask" && deps.noAsk) {
      if (await deps.nativeAsk?.(command, d.rule ?? "", input)) {
        report("ask", "native-ask");
        return {};
      }
      report("deny", "no-ask");
      return preToolUse(
        "deny",
        `${d.reason ?? ""}\nThis harness cannot ask for confirmation for this form, so the command was not run: ask the user to run it.`,
        deps.harness,
      );
    }

    if (d.action === "ask") {
      report("ask");
      const argv = d.rule
        ? previewCommand(d.rule, command, rules, facts.env)
        : null;
      return preToolUse(
        "ask",
        argv
          ? withPreview(
              d.reason ?? "",
              (await within(
                (signal) =>
                  Promise.resolve(
                    (deps.run ?? run)(argv, input.cwd, undefined, signal),
                  ),
                Math.min(deps.previewMs ?? PREVIEW_MS, left()),
                "",
                rootSignal,
              )) ?? "",
            )
          : d.reason,
        deps.harness,
      );
    }

    if (set !== null) state.unattended = set;

    if (!deps.noAsk && pureRead(command) && inWorkTree(input.cwd, deps.env)) {
      allowed("read");
      if (deps.harness === "antigravity") {
        return {
          stdout: JSON.stringify({
            decision: "allow",
            reason: "guard: a plain read of non-secret files",
          }),
        };
      }
      return {
        stdout: JSON.stringify({
          hookSpecificOutput: {
            hookEventName: "PreToolUse",
            permissionDecision: "allow",
            permissionDecisionReason: "guard: a plain read of non-secret files",
            ...(d.context ? { additionalContext: d.context } : {}),
          },
        }),
      };
    }

    allowed();
    return d.context
      ? deps.harness === "antigravity"
        ? {}
        : note(d.context)
      : {};
  } catch (err: unknown) {
    const errorObj = err instanceof Error ? err : null;
    // A crash must not let an unattended run's write through: every command is denied there, not only risky ones.
    const strict = ctx.state === "registered" && ctx.mode === "unattended";
    const risky = toggles.risky && crashRisky(command, rules);
    if (strict || risky) {
      appendDecision(deps.env, {
        decision: "deny",
        rule: "guard-error",
        cmd_hash: commandHash(command),
      });
      fire(
        deps,
        "guard.decision",
        {
          rule: "guard-error",
          action: "deny",
          cmd_class: "guard-error",
          tool: input.tool_name ?? "",
          session_id: input.session_id,
          tool_use_id: input.tool_use_id,
          cmd_hash: commandHash(command),
        },
        input.cwd,
      );
    }
    return strict || risky
      ? preToolUse(
          "deny",
          `The command guard failed, so this ${strict ? "" : "risky "}command was not run: ${errorObj ? errorObj.message : String(err)}`,
          deps.harness,
        )
      : {};
  }
}
