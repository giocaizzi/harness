import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { rules } from "../core/rules.mjs";
import type { HostFacts } from "../core/types.mjs";
import { crashRisky, crashResult } from "../runtime/handlers/respond.mjs";
import { handle } from "../runtime/handlers/handle.mjs";
import { pythonManager } from "../runtime/services/host-facts.mjs";
import type { ExtendedHookInput } from "../runtime/handlers/handle.mjs";
import type { GuardDeps, HandleResult } from "../runtime/handlers/respond.mjs";
import type {
  HookSpecificOutput,
  HookOutputPayload,
} from "../runtime/types.mjs";

const calm = async (): Promise<HostFacts> => {
  await Promise.resolve();
  return { load1: 1, freeGb: 100 };
};

const setup = (
  deps: Partial<GuardDeps> = {},
): ((input: ExtendedHookInput) => Promise<HandleResult>) => {
  const dataDir = mkdtempSync(join(tmpdir(), "guard-test-"));
  return (input) =>
    handle(
      { session_id: "s1", cwd: "/", ...input },
      {
        dataDir,
        env: {},
        hostFacts: calm,
        run: async () => {
          await Promise.resolve();
          return null;
        },
        pythonManager,
        ...deps,
      },
    );
};

const decision = (out: HandleResult): HookSpecificOutput | undefined => {
  if (!out.stdout) return undefined;
  const parsed = JSON.parse(out.stdout) as HookOutputPayload;
  return parsed.hookSpecificOutput;
};

void test("VS Code task tools are judged by the command they run", async () => {
  // the task commands include a build: the host rule's once-a-session routing (#437) is not what this judges
  const h = setup({ env: { GUARD_HOST_CHECK: "off" } });
  const ws = mkdtempSync(join(tmpdir(), "guard-test-"));
  mkdirSync(join(ws, ".vscode"));
  writeFileSync(
    join(ws, ".vscode", "tasks.json"),
    '{\n  // build tasks\n  "version": "2.0.0",\n  "tasks": [\n    { "label": "wipe", "type": "shell", "command": "rm", "args": ["-rf", "src"], },\n  ],\n}\n',
  );
  const task = (
    tool_name: string,
    tool_input: Record<string, unknown>,
  ): Promise<HandleResult> =>
    h({ hook_event_name: "PreToolUse", tool_name, tool_input });
  assert.equal(
    decision(
      await task("create_and_run_task", {
        workspaceFolder: ws,
        task: {
          label: "x",
          type: "shell",
          command: "rm",
          args: ["-rf", "src"],
        },
      }),
    )?.permissionDecision,
    "ask",
  );
  assert.equal(
    decision(await task("run_task", { id: "shell: wipe", workspaceFolder: ws }))
      ?.permissionDecision,
    "ask",
  );
  assert.equal(
    decision(await task("run_task", { id: "wipe", workspaceFolder: ws }))
      ?.permissionDecision,
    "ask",
  );
  assert.equal(
    decision(
      await task("create_and_run_task", {
        workspaceFolder: ws,
        task: {
          label: "b",
          type: "shell",
          command: "npm",
          args: ["run", "build"],
        },
      }),
    ),
    undefined,
  );
  assert.match(
    decision(
      await task("run_task", { id: "shell: missing", workspaceFolder: ws }),
    )?.additionalContext ?? "",
    /could not read the command/,
  );
});

void test("crashRisky: a lease push counts as risky when the guard crashes (G17 round 5)", () => {
  for (const c of [
    "git push --force-with-lease",
    "git push --force-w origin HEAD",
    "git push --force origin main",
  ])
    assert.equal(crashRisky(c, rules), true, c);
  for (const c of ["git push origin feat/x", "ls"])
    assert.equal(crashRisky(c, rules), false, c);
});

void test("crashResult: a crash denies a tool call in a run, whatever its mode, and allows the rest", () => {
  const tool = { hook_event_name: "PreToolUse" };
  const stop = { hook_event_name: "Stop" };
  for (const env of [
    { AGENT_RUN_ID: "r1" },
    { AGENT_RUN_MANIFEST: "/m.json" },
    { AGENT_RUN_MANIFEST: "" },
    { AGENT_RUN_MANIFEST: "  " },
    { AGENT_RUN_ID: "r1", AGENT_RUN_MODE: "attended" },
  ]) {
    const out = crashResult(tool, env, "claude");
    assert.match(
      out.stdout ?? "",
      /"permissionDecision":"deny".*The command guard failed in a registered run/,
      JSON.stringify(env),
    );
    assert.deepEqual(crashResult(stop, env), {}, "only a tool call is denied");
  }
  for (const env of [{}, { AGENT_RUN_ID: " " }]) {
    assert.deepEqual(crashResult(tool, env), {}, JSON.stringify(env));
  }
});

void test("SessionStart: one guard.session per session and process, with the plugin versions", async () => {
  const cache = join(
    mkdtempSync(join(tmpdir(), "guard-test-")),
    "cache",
    "mkt",
  );
  const pluginList: readonly (readonly [string, string])[] = [
    ["guard", "1.2.3"],
    ["dev-tools", "4.5.6"],
  ];
  for (const [p, v] of pluginList) {
    mkdirSync(join(cache, p, v, ".claude-plugin"), { recursive: true });
    writeFileSync(
      join(cache, p, v, ".claude-plugin", "plugin.json"),
      JSON.stringify({ name: p, version: v }),
    );
  }
  const events: [string, Record<string, unknown>][] = [];
  const dataDir = mkdtempSync(join(tmpdir(), "guard-test-"));
  const h = (
    processId: number,
    pluginRoot = join(cache, "guard", "1.2.3"),
  ): Promise<HandleResult> =>
    handle(
      {
        session_id: "s1",
        cwd: "/",
        hook_event_name: "SessionStart",
        source: "startup",
      },
      {
        dataDir,
        env: {},
        hostFacts: calm,
        run: async () => {
          await Promise.resolve();
          return null;
        },
        pythonManager,
        processId,
        pluginRoot,
        emit: (e, a) => {
          events.push([e, a]);
        },
      },
    );
  const out = await h(10);
  assert.deepEqual(out, {});
  assert.deepEqual(
    events.map(([e, a]) => [
      e,
      a.session_id,
      a.source,
      a.plugin_version_guard,
      a.plugin_version_dev_tools,
    ]),
    [["guard.session", "s1", "startup", "1.2.3", "4.5.6"]],
  );
  await h(10);
  assert.equal(
    events.length,
    1,
    "a compact or second hook of the same process is silent",
  );
  await h(11);
  assert.equal(events.length, 2, "a resume is a new process");
  assert.deepEqual(
    await h(12, join(cache, "missing", "nothing")),
    {},
    "an unreadable plugin root never throws and prints nothing",
  );
});
