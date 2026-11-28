import assert from "node:assert/strict";
import { spawnSync, execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeEach, afterEach, test } from "node:test";
import { createGuard } from "../adapters/bridge.mjs";
import { takeAgentNotes } from "../runtime/services/lifecycle.mjs";
import { GuardPlugin } from "../adapters/opencode.mjs";
import type { OpencodeClient } from "../adapters/opencode.mjs";
import guardExtension from "../adapters/pi.mjs";
import type { PiApp, PiContext } from "../adapters/pi.mjs";
import type { GuardDeps } from "../runtime/types.mjs";

const inheritedParentSession = process.env.GUARD_PARENT_SESSION;
const inheritedAgentId = process.env.GUARD_AGENT_ID;

const dir = (files: Record<string, string> = {}): string => {
  const d = mkdtempSync(join(tmpdir(), "adapter-test-"));
  for (const [name, content] of Object.entries(files)) {
    writeFileSync(join(d, name), content);
  }
  return d;
};

const deps = (): GuardDeps => ({
  hostFacts: async () => {
    await Promise.resolve();
    return {};
  },
  run: async () => {
    await Promise.resolve();
    return null;
  },
  emit: async () => {
    await Promise.resolve();
  },
  launch: () => null,
  dataDir: dir(),
});

interface FakePiResult {
  api: PiApp;
  handlers: Record<string, (event: unknown, ctx: PiContext) => unknown>;
  sent: string[];
}

const fakePi = (): FakePiResult => {
  const handlers: Record<string, (event: unknown, ctx: PiContext) => unknown> =
    {};
  const sent: string[] = [];
  return {
    handlers,
    sent,
    api: {
      on: ((e: string, f: (ev: unknown, ctx: PiContext) => unknown) => {
        handlers[e] = f;
      }) as PiApp["on"],
      sendUserMessage: async (m: string) => {
        await Promise.resolve();
        sent.push(m);
      },
    },
  };
};

// A run whose registration cannot be trusted (AGENT_RUN_ID without a manifest) denies every tool call and blocks the
// stop twice at most, in every adapter, with no trusted file involved.
const FAILED_RUNS: readonly {
  env: Record<string, string>;
  name: string;
  stop: RegExp;
  tool: RegExp;
}[] = [
  {
    name: "registration",
    env: { AGENT_RUN_ID: "run-1" },
    tool: /^Run registration failed: AGENT_RUN_ID is set but AGENT_RUN_MANIFEST is not\./,
    stop: /^Run registration failed: AGENT_RUN_ID is set but AGENT_RUN_MANIFEST is not\./,
  },
];

// The real hook processes, as each harness's own hooks file starts them.
const GUARD_PLUGIN = fileURLToPath(new URL("../", import.meta.url));
const hookArgs = (file: string, event: string): string[] => {
  const json = JSON.parse(readFileSync(join(GUARD_PLUGIN, file), "utf8")) as {
    hooks: Record<string, { hooks: { command: string }[] }[]>;
  };
  const command = json.hooks[event]?.[0]?.hooks[0]?.command ?? "";
  const tokens = (
    command
      .replaceAll("${CLAUDE_PLUGIN_ROOT}", GUARD_PLUGIN.replace(/[\\/]$/, ""))
      .match(/"[^"]*"|\S+/g) ?? []
  ).map((t) => t.replace(/^"|"$/g, ""));
  assert.equal(tokens[0], "node", command);
  return tokens.slice(1);
};
let sessionCounter = 0;
const spawnHook = (
  args: string[],
  payload: Record<string, unknown>,
  env: Record<string, string>,
) => {
  const clean = Object.fromEntries(
    Object.entries(process.env).filter(
      ([k]) =>
        !k.startsWith("GUARD_") &&
        !k.endsWith("_PLUGIN_DATA") &&
        k !== "CLAUDE_PLUGIN_ROOT",
    ),
  );
  sessionCounter += 1;
  const r = spawnSync(process.execPath, args, {
    input: JSON.stringify({
      cwd: dir(),
      session_id: `adapters-${String(process.pid)}-${String(sessionCounter)}`,
      ...payload,
    }),
    encoding: "utf8",
    env: {
      ...clean,
      GUARD_OTEL: "off",
      GUARD_STOP_CHECK: "off",
      AGENT_RUN_EVENTS_FILE: "",
      ...env,
    },
  });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout) as Record<string, unknown>;
};
const shell = (tool: string, command = "ls") => ({
  hook_event_name: "PreToolUse",
  tool_name: tool,
  tool_input: { command },
});

// The branch lifecycle reminder: a toast (opencode) or a notification (pi) on idle and settle, never a re-prompt.
const lifecycleRepo = (): string => {
  const root = dir();
  const g = (cwd: string, ...args: readonly string[]) =>
    execFileSync("git", args, { cwd, stdio: "ignore" });
  g(root, "init", "-q", "--bare", "-b", "main", "origin.git");
  g(root, "clone", "-q", "origin.git", "work");
  const work = join(root, "work");
  g(work, "config", "user.email", "a@example.com");
  g(work, "config", "user.name", "a");
  g(work, "config", "commit.gpgsign", "false");
  g(work, "commit", "-q", "--allow-empty", "-m", "init");
  g(work, "push", "-q", "origin", "HEAD:main");
  g(work, "switch", "-q", "-c", "feat/x");
  g(work, "commit", "-q", "--allow-empty", "-m", "work");
  return work;
};

const withLifecycle = async (fn: () => Promise<void>): Promise<void> => {
  const saved = process.env.GUARD_LIFECYCLE;
  process.env.GUARD_LIFECYCLE = "on";
  try {
    await fn();
  } finally {
    if (saved === undefined) delete process.env.GUARD_LIFECYCLE;
    else process.env.GUARD_LIFECYCLE = saved;
  }
};

const REMINDER = /^`feat\/x` has 1 commit\(s\) origin does not have: push them/;

beforeEach(() => {
  delete process.env.GUARD_PARENT_SESSION;
  delete process.env.GUARD_AGENT_ID;
});

afterEach(() => {
  if (inheritedParentSession === undefined)
    delete process.env.GUARD_PARENT_SESSION;
  else process.env.GUARD_PARENT_SESSION = inheritedParentSession;
  if (inheritedAgentId === undefined) delete process.env.GUARD_AGENT_ID;
  else process.env.GUARD_AGENT_ID = inheritedAgentId;
});

delete process.env.GUARD_STOP_CHECK;
delete process.env.GUARD_UNATTENDED;
for (const k of [
  "GUARD_RESULT_GATE",
  "AGENT_RUN_MANIFEST",
  "AGENT_RUN_ID",
  "AGENT_RUN_TICKET",
  "AGENT_RUN_MODE",
  "AGENT_RUN_FILE",
  "AGENT_RUN_EVENTS_FILE",
]) {
  Reflect.deleteProperty(process.env, k);
}

void test("command harnesses: a failed registration denies PreToolUse in each harness's shape", () => {
  const claudeArgs = hookArgs("hooks/hooks.json", "PreToolUse");
  const codexArgs = hookArgs(".generated/codex/hooks.json", "PreToolUse");
  assert.ok(codexArgs.includes("--harness=codex"));
  const antigravityArgs = [
    join(GUARD_PLUGIN, "hooks", "guard.mjs"),
    "PreToolUse",
    "--harness=antigravity",
  ];
  for (const c of FAILED_RUNS) {
    const withEvents = (extra: Record<string, string>) => ({
      ...c.env,
      ...extra,
    });
    const harnesses: [
      string,
      string[],
      Record<string, unknown>,
      Record<string, string>,
    ][] = [
      ["claude", claudeArgs, shell("Bash"), { CLAUDE_PLUGIN_DATA: dir() }],
      ["copilot", claudeArgs, shell("bash"), { COPILOT_PLUGIN_DATA: dir() }],
      [
        "vscode",
        claudeArgs,
        shell("run_in_terminal"),
        { CLAUDE_PLUGIN_ROOT: GUARD_PLUGIN },
      ],
      ["codex", codexArgs, shell("Bash"), { CLAUDE_PLUGIN_DATA: dir() }],
    ];
    for (const [name, args, payload, extra] of harnesses) {
      const out = spawnHook(args, payload, withEvents(extra)) as {
        hookSpecificOutput?: {
          permissionDecision?: string;
          permissionDecisionReason?: string;
        };
      };
      assert.equal(
        out.hookSpecificOutput?.permissionDecision,
        "deny",
        `${c.name} ${name}`,
      );
      assert.match(
        out.hookSpecificOutput.permissionDecisionReason ?? "",
        c.tool,
        `${c.name} ${name}`,
      );
    }
    const anti = spawnHook(
      antigravityArgs,
      {
        hook_event_name: "PreToolUse",
        toolCall: { name: "run_command", args: { CommandLine: "ls" } },
      },
      withEvents({ CLAUDE_PLUGIN_DATA: dir() }),
    );
    assert.equal(anti.decision, "deny", c.name);
    assert.match(String(anti.reason), c.tool);
  }
});

void test("command harnesses: a failed registration blocks Stop in each harness's shape, twice at most", () => {
  const claudeArgs = hookArgs("hooks/hooks.json", "Stop");
  const codexArgs = hookArgs(".generated/codex/hooks.json", "Stop");
  const antigravityArgs = [
    join(GUARD_PLUGIN, "hooks", "stop.mjs"),
    "Stop",
    "--harness=antigravity",
  ];
  const stop = { hook_event_name: "Stop" };
  for (const c of FAILED_RUNS) {
    const claude = spawnHook(claudeArgs, stop, {
      ...c.env,
      CLAUDE_PLUGIN_DATA: dir(),
    });
    assert.equal(claude.decision, "block", c.name);
    assert.match(String(claude.reason), c.stop);
    assert.match(String(claude.reason), / \(block 1 of 2\)$/);
    const codex = spawnHook(codexArgs, stop, {
      ...c.env,
      CLAUDE_PLUGIN_DATA: dir(),
    });
    assert.deepEqual(Object.keys(codex).sort(), ["decision", "reason"]);
    assert.equal(codex.decision, "block");
    assert.match(String(codex.reason), c.stop);
    const anti = spawnHook(antigravityArgs, stop, {
      ...c.env,
      CLAUDE_PLUGIN_DATA: dir(),
    });
    assert.equal(anti.decision, "continue", c.name);
    assert.match(String(anti.reason), c.stop);
    // the cap: the same session and data dir blocks twice, then lets go
    const data = dir();
    const capped = { ...c.env, CLAUDE_PLUGIN_DATA: data };
    const session = { ...stop, session_id: `adapters-cap-${c.name}` };
    const first = spawnHook(claudeArgs, session, capped);
    const second = spawnHook(claudeArgs, session, capped);
    assert.match(String(first.reason), / \(block 1 of 2\)$/);
    assert.match(String(second.reason), / \(block 2 of 2\)$/);
    const third = spawnSync(process.execPath, claudeArgs, {
      input: JSON.stringify({ cwd: dir(), ...session }),
      encoding: "utf8",
      env: {
        ...process.env,
        ...capped,
        GUARD_OTEL: "off",
        GUARD_STOP_CHECK: "off",
      },
    });
    assert.equal(third.status, 0, third.stderr);
    assert.equal(third.stdout.trim(), "", c.name);
  }
});

void test("opencode: an idle session with unpushed work gets a toast once, never a prompt, and a queued note", async () => {
  await withLifecycle(async () => {
    const toasts: { body: { message?: string; variant?: string } }[] = [];
    const prompts: unknown[] = [];
    const client = {
      session: {
        get: async () => {
          await Promise.resolve();
          return null;
        },
        prompt: async (p: unknown) => {
          await Promise.resolve();
          prompts.push(p);
        },
      },
      tui: {
        showToast: async (t: { body: { message?: string } }) => {
          await Promise.resolve();
          toasts.push(t);
        },
      },
    } as unknown as OpencodeClient;
    const d = deps();
    const hooks = await GuardPlugin({ client, directory: lifecycleRepo() }, d);
    const idleOnce = () =>
      hooks.event({
        event: { type: "session.idle", properties: { sessionID: "oc-life" } },
      });
    await idleOnce();
    await idleOnce();
    assert.equal(toasts.length, 1);
    assert.match(toasts[0]?.body.message ?? "", REMINDER);
    assert.equal(toasts[0]?.body.variant, "warning");
    assert.equal(prompts.length, 0);
    assert.match(takeAgentNotes(d.dataDir ?? "", "oc-life")[0] ?? "", REMINDER);
  });
});

void test("pi: a settled agent with unpushed work gets a notification once, never a message, and a queued note", async () => {
  await withLifecycle(async () => {
    const { handlers, sent, api } = fakePi();
    const d = deps();
    guardExtension(api, d);
    const notes: { level?: string; message: string }[] = [];
    const ctx: PiContext = {
      cwd: lifecycleRepo(),
      sessionManager: { getSessionId: () => "pi-life" },
      ui: {
        confirm: async () => {
          await Promise.resolve();
          return true;
        },
        notify: (message, level) => {
          notes.push({ message, level });
        },
      },
    };
    await handlers.agent_settled?.({ aborted: false }, ctx);
    await handlers.agent_settled?.({ aborted: false }, ctx);
    assert.equal(notes.length, 1);
    assert.match(notes[0]?.message ?? "", REMINDER);
    assert.equal(notes[0]?.level, "warning");
    assert.equal(sent.length, 0);
    assert.match(takeAgentNotes(d.dataDir ?? "", "pi-life")[0] ?? "", REMINDER);
  });
});

void test("createGuard: lifecycle is silent with GUARD_LIFECYCLE=off", () => {
  const prev = process.env.GUARD_LIFECYCLE;
  process.env.GUARD_LIFECYCLE = "off";
  try {
    const guard = createGuard({ harness: "pi", deps: deps() });
    assert.equal(
      guard.lifecycle({ cwd: lifecycleRepo(), sessionId: "off" }),
      null,
    );
  } finally {
    if (prev === undefined) delete process.env.GUARD_LIFECYCLE;
    else process.env.GUARD_LIFECYCLE = prev;
  }
});
