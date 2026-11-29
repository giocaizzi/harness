import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { handle } from "../runtime/handlers/handle.mjs";
import { pythonManager } from "../runtime/services/host-facts.mjs";
import type { ExtendedHookInput } from "../runtime/handlers/handle.mjs";
import type { HookOutputPayload } from "../runtime/types.mjs";

// Run on a Windows host only (CI's `windows-scripts` job): a registered unattended run, the PowerShell tool and a real
// temporary repo, so the paths are the host's own (`C:\Users\...`).
const skip = process.platform !== "win32";

const manifest = join(
  mkdtempSync(join(tmpdir(), "guard-win32-reg-")),
  "m.json",
);
writeFileSync(
  manifest,
  JSON.stringify({
    contract: 3,
    runner: "acme-runner",
    labels: { approval: "agent-ok", takeover: "factory-takeover" },
    requires: ["labels"],
  }),
);
const RO = {
  writable: () => false,
  owner: () => false,
  readOnlyMount: () => false,
};
const dataDir = mkdtempSync(join(tmpdir(), "guard-win32-data-"));
const nativeRepo = mkdtempSync(join(tmpdir(), "guard-win32-repo-"));
const repo = realpathSync(nativeRepo);
mkdirSync(join(repo, ".git"));

const denied = async (input: ExtendedHookInput): Promise<boolean> => {
  const out = await handle(
    { session_id: "s1", cwd: repo, ...input },
    {
      dataDir,
      env: {
        AGENT_RUN_ID: "r1",
        AGENT_RUN_TICKET: "acme/app#7",
        AGENT_RUN_MANIFEST: manifest,
        GUARD_OTEL: "off",
      },
      hostFacts: () => Promise.resolve({ load1: 1, freeGb: 100 }),
      run: () => Promise.resolve(null),
      pythonManager,
      runVet: RO,
    },
  );
  if (!out.stdout) return false;
  const parsed = JSON.parse(out.stdout) as HookOutputPayload;
  return parsed.hookSpecificOutput?.permissionDecision === "deny";
};
const powershell = (command: string): ExtendedHookInput => ({
  hook_event_name: "PreToolUse",
  tool_name: "PowerShell",
  tool_input: { command },
});

void test(
  "win32: PowerShell writes to an ordinary backslash path pass; a protected one is denied",
  { skip },
  async () => {
    for (const command of [
      String.raw`Set-Content C:\temp\x.txt a`,
      String.raw`Set-Content -Path ${repo}\src\x -Value a`,
      String.raw`Get-Date | Out-File C:\temp\x.txt`,
      String.raw`Out-File -FilePath C:\Users\runneradmin\Desktop\x.txt`,
      String.raw`Remove-Item ${repo}\build -Recurse`,
      String.raw`echo a > C:\temp\x.txt`,
      String.raw`cd C:\temp; echo a > x.txt`,
      String.raw`Copy-Item x ..\..`,
      String.raw`Set-Content -Path C:\Temp\out.txt -Value a`,
      `Set-Content 'C:\\temp\\x.txt' a`,
      "echo a > C:/temp/x.txt",
      String.raw`Set-Content $env:TEMP\x.txt a`,
      'Set-Content log.txt "error: failed"',
    ])
      assert.equal(await denied(powershell(command)), false, command);
    for (const command of [
      String.raw`Set-Content ${repo}\.github\x a`,
      `Set-Content '${repo}\\.github\\x' a`,
      `Set-Content "${repo}\\.github\\x" a`,
    ])
      assert.equal(await denied(powershell(command)), true, command);
  },
);

void test(
  "win32: the edit tool denies a protected path in the host's own spelling",
  { skip },
  async () => {
    const edit = (file_path: string): ExtendedHookInput => ({
      hook_event_name: "PreToolUse",
      tool_name: "Write",
      tool_input: { file_path },
    });
    for (const cwd of new Set([repo, nativeRepo])) {
      for (const root of new Set([repo, nativeRepo])) {
        for (const file of [String.raw`${root}\.github\x`, `${root}/.github/x`])
          assert.equal(await denied({ ...edit(file), cwd }), true, file);
        assert.equal(
          await denied({ ...edit(String.raw`${root}\src\x`), cwd }),
          false,
        );
      }
    }
  },
);
