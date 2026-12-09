import type { HookInput, HookSpecificOutput } from "../types.mjs";
import { resolve } from "node:path";
import { type SpawnSyncReturns, spawnSync } from "node:child_process";
import { ruleOn } from "../../core/toggles.mjs";
import { isEditTool } from "./harnesses.mjs";
import { existsSync, readFileSync } from "node:fs";
import { performance } from "node:perf_hooks";
import { isTempPath } from "../../core/engine.mjs";

const PS_LINT =
  "if (Get-Module -ListAvailable -Name PSScriptAnalyzer) { $r = Invoke-ScriptAnalyzer -Path $env:GUARD_LINT_FILE -Severity Error,Warning; " +
  "if ($r) { $r | Format-List RuleName,Line,Message | Out-String } }";
const LINT_TIMEOUT_MS = 50_000;

export interface ToolInputObject {
  command?: unknown;
  filePath?: unknown;
  file_path?: unknown;
  input?: unknown;
  path?: unknown;
  paths?: unknown;
  replacements?: readonly { filePath?: unknown }[];
}

interface ReplacementItem {
  filePath?: unknown;
}

// Edited files: Claude `file_path`, Copilot `path`, VS Code `filePath` or `replacements[].filePath`, the
// `*** Add/Update File:` lines of an apply_patch (Copilot sends the patch as the whole tool_input, VS Code as `input`,
// Codex as `command`), and the `paths` an adapter lists beside any of them (OMP's multi-file edits).
// The paths as the tool call spells them, nothing resolved.
export function editedPaths(input: HookInput): string[] {
  const t = input.tool_input;
  let patch: string | undefined;
  let paths: unknown[] = [];
  let listed: unknown[] = [];

  if (typeof t === "string") {
    patch = t;
  } else if (t && typeof t === "object") {
    const obj = t as ToolInputObject;
    listed = Array.isArray(obj.paths) ? (obj.paths as unknown[]) : [];
    if (
      typeof obj.command === "string" &&
      obj.command.trimStart().startsWith("*** Begin Patch")
    ) {
      patch = obj.command;
    } else if (typeof obj.input === "string") {
      patch = obj.input;
    } else {
      const singlePath = obj.file_path ?? obj.path ?? obj.filePath;
      const repPaths = Array.isArray(obj.replacements)
        ? (obj.replacements as readonly ReplacementItem[]).map(
            (r) => r.filePath,
          )
        : [];
      paths = [singlePath, ...repPaths];
    }
  }

  if (typeof patch === "string") {
    const matches = [...patch.matchAll(/^\*\*\* (?:Add|Update) File: (.+)$/gm)];
    paths = matches.map((m) => m[1]?.trim());
  }

  return [...paths, ...listed].filter(
    (p): p is string => typeof p === "string" && p.length > 0,
  );
}

export function editedFiles(input: HookInput): string[] {
  const baseDir = input.cwd ?? ".";
  return [...new Set(editedPaths(input).map((p) => resolve(baseDir, p)))];
}

export interface LintResult {
  additionalContext: string;
  hookSpecificOutput: HookSpecificOutput;
}

export type SpawnSyncFn = (
  cmd: string,
  args: readonly string[],
  opts?: unknown,
) => SpawnSyncReturns<string>;

export function lintFile(
  input: HookInput,
  run: SpawnSyncFn = spawnSync as unknown as SpawnSyncFn,
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  now: () => number = () => performance.now(),
): LintResult | null {
  const tool = input.tool_name ?? "";
  if (!ruleOn(env, "lint")) return null;
  if (!isEditTool(tool) && tool.toLowerCase() !== "apply_patch") return null;
  const deadline = now() + LINT_TIMEOUT_MS;
  const found: string[] = [];
  for (const file of editedFiles(input)) {
    if (deadline - now() <= 0) break;
    const result = lintOne(file, run, platform, env, deadline, now);
    if (result) found.push(result);
  }
  if (!found.length) return null;
  const context = found.join("\n\n");
  // Claude and VS Code read hookSpecificOutput; Copilot CLI reads the top-level additionalContext.
  return {
    additionalContext: context,
    hookSpecificOutput: {
      hookEventName: "PostToolUse",
      additionalContext: context,
    },
  };
}

// A shell script shellcheck can read: a bash, sh, dash or ksh shebang, or none. zsh, fish and the rest are skipped.
const POSIX_SHEBANG = /^#!\s*(?:\S*\/)?(?:env\s+(?:-\S+\s+)*)?(?:ba|da|k)?sh\b/;

function lintOne(
  file: string,
  run: SpawnSyncFn,
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
  deadline: number,
  now: () => number,
): string | null {
  // Scratch files in a temp dir are not the repo's to fix.
  if (!existsSync(file) || isTempPath(file, env)) return null;
  const timeout = Math.floor(deadline - now());
  if (timeout <= 0) return null;
  const opts = {
    encoding: "utf8" as const,
    timeout,
    windowsHide: true,
  };
  let out = "";
  if (/\.(sh|bash)$/i.test(file)) {
    const content = readFileSync(file, "utf8");
    const first = content.split("\n", 1)[0] ?? "";
    if (first.startsWith("#!") && !POSIX_SHEBANG.test(first)) return null;
    const r = run("shellcheck", [file], opts);
    if (!r.error && r.status !== 0) {
      out = `${r.stdout}${r.stderr}`;
    }
  } else if (/\.ps1$/i.test(file)) {
    const r = run(
      platform === "win32" ? "powershell" : "pwsh",
      ["-NoProfile", "-Command", PS_LINT],
      { ...opts, env: { ...process.env, GUARD_LINT_FILE: file } },
    );
    if (!r.error && r.status === 0) {
      out = r.stdout;
    }
  }
  const trimmed = out.trim();
  return trimmed ? `Lint findings in ${file}; fix them:\n${trimmed}` : null;
}
