import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, writeFileSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, afterEach, test } from "node:test";
import { createGuard } from "../adapters/bridge.mjs";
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

const forced = async (fn: () => Promise<void>): Promise<void> => {
  process.env.GUARD_STOP_CHECK = "force";
  try {
    await fn();
  } finally {
    delete process.env.GUARD_STOP_CHECK;
  }
};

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

// A registered run: a trusted temp manifest (out of reach of this user through the PrepareOptions probes, as
// hooks/session.test.mts does), its variables on process.env (the bridge's stop reads them there) and a data dir of
// its own. Everything is restored afterwards.
const OUT_OF_REACH = {
  writable: () => false,
  owner: () => false,
  readOnlyMount: () => false,
};
const TEMPLATE = ".acme/runs/{ticket_number}/result.json";
const trusted = (): GuardDeps => ({ ...deps(), runVet: OUT_OF_REACH });
const writeManifest = (body: Record<string, unknown>): string => {
  const file = join(dir(), "run.json");
  writeFileSync(
    file,
    JSON.stringify({ contract: 3, runner: "acme-runner", ...body }),
  );
  return file;
};
const resultManifest = (checker?: string): string =>
  writeManifest({
    requires: ["result-gate"],
    result: { file: TEMPLATE, ...(checker ? { checker } : {}) },
  });
const checkerFile = (body: string): string => {
  const file = join(dir(), "checker.mjs");
  writeFileSync(file, body);
  return file;
};
const withEnv = async (
  vars: Record<string, string>,
  fn: () => Promise<void>,
): Promise<void> => {
  const saved = Object.entries(process.env).filter(([k]) => k in vars);
  Object.assign(process.env, vars);
  try {
    await fn();
  } finally {
    for (const k of Object.keys(vars)) Reflect.deleteProperty(process.env, k);
    for (const [k, v] of saved) process.env[k] = v;
  }
};
const registeredRun = async (
  manifest: string,
  fn: (cwd: string) => Promise<void>,
  extra: Record<string, string> = {},
): Promise<void> => {
  const cwd = dir();
  execFileSync("git", ["init", "-q", cwd]);
  await withEnv(
    {
      AGENT_RUN_MANIFEST: manifest,
      AGENT_RUN_ID: "run-1",
      AGENT_RUN_TICKET: "acme/app#12",
      CLAUDE_PLUGIN_DATA: dir(),
      ...extra,
    },
    () => fn(cwd),
  );
};
const ocClient = (sent?: string[]): OpencodeClient => ({
  session: {
    get: async () => {
      await Promise.resolve();
      return null;
    },
    prompt: async (p: { body: { parts: { text: string }[] } }) => {
      await Promise.resolve();
      sent?.push(p.body.parts[0]?.text ?? "");
    },
  },
  tui: {
    showToast: async () => {
      await Promise.resolve();
    },
  },
});
const piCtx = (cwd: string): PiContext => ({
  cwd,
  sessionManager: { getSessionId: () => "p1" },
  ui: {
    confirm: async () => {
      await Promise.resolve();
      return true;
    },
    notify: () => {
      /* noop */
    },
  },
});
const idle = (hooks: Awaited<ReturnType<typeof GuardPlugin>>) =>
  hooks.event({
    event: { type: "session.idle", properties: { sessionID: "s" } },
  });

interface EventFileLine {
  cmd_hash?: string;
  decision?: string;
  span_id?: string;
  trace_id?: string;
}

interface OtelAttribute {
  key: string;
  value: { stringValue: string };
}

interface OtelExportBody {
  resourceLogs: {
    resource: { attributes: OtelAttribute[] };
    scopeLogs: {
      logRecords: {
        attributes: OtelAttribute[];
        body: { stringValue: string };
        spanId: string;
        traceId: string;
      }[];
    }[];
  }[];
}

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

void test("opencode: a denied command throws, a risky one too (no ask), a plain one passes", async () => {
  const mockClient = {
    session: {
      get: async () => {
        await Promise.resolve();
        return null;
      },
      prompt: async () => {
        await Promise.resolve();
      },
    },
    tui: {
      showToast: async () => {
        await Promise.resolve();
      },
    },
  } as unknown as OpencodeClient;
  const hooks = await GuardPlugin(
    { client: mockClient, directory: dir({ "uv.lock": "" }) },
    deps(),
  );
  const before = (command: string) =>
    hooks["tool.execute.before"](
      { tool: "bash", sessionID: "s", callID: "c" },
      { args: { command } },
    );
  await assert.rejects(before("pip install x"), /uses uv/);
  await assert.rejects(before("rm -rf ~/x"), /cannot ask/);
  await before("ls");
});

void test("opencode: the config hook appends bash asks last, and a covered risky command is left to opencode", async () => {
  const sessionPermission: {
    action?: string;
    pattern?: string;
    permission?: string;
  }[] = [];
  const client = {
    session: {
      get: async () => {
        await Promise.resolve();
        return { data: { permission: sessionPermission } };
      },
      prompt: async () => {
        await Promise.resolve();
      },
    },
    tui: {
      showToast: async () => {
        await Promise.resolve();
      },
    },
  } as unknown as OpencodeClient;
  const hooks = await GuardPlugin({ client, directory: dir() }, deps());
  const cfg = {
    permission: { bash: { "rm -rf *": "allow", "*": "allow" }, "*": "allow" },
    agent: {
      scout: { permission: { edit: "deny" } },
      x: {},
    },
  };
  await hooks.config(cfg);
  assert.deepEqual(Object.keys(cfg.permission), ["*", "bash"]);
  const bash = Object.entries(cfg.permission.bash);
  assert.deepEqual(bash[0], ["*", "allow"]);
  assert.deepEqual(bash[bash.length - 1], ["security dump-keychain *", "ask"]);
  assert.equal(cfg.permission.bash["rm -rf *"], "ask");
  assert.equal(
    (cfg.agent.scout.permission as { bash?: Record<string, string> }).bash?.[
      "git reset --hard *"
    ],
    "ask",
  );
  assert.equal((cfg.agent.x as { permission?: unknown }).permission, undefined);
  const before = (command: string) =>
    hooks["tool.execute.before"](
      { tool: "bash", sessionID: "s", callID: "c" },
      { args: { command } },
    );
  await before("rm -rf build");
  await assert.rejects(before("cd . && rm -rf build"), /cannot ask/);
  await assert.rejects(before("rm -rf ~/x"), /cannot ask/);
  sessionPermission.push({
    permission: "bash",
    pattern: "*",
    action: "allow",
  });
  await assert.rejects(before("rm -rf build"), /cannot ask/);
});

void test("opencode: `run --auto` approves asks itself, so the guard denies", async () => {
  for (const flag of [
    ["--auto"],
    ["--auto=true"],
    ["--auto", "true"],
    ["--auto=1"],
  ]) {
    const client = {
      session: {
        get: async () => {
          await Promise.resolve();
          return { data: {} };
        },
        prompt: async () => {
          await Promise.resolve();
        },
      },
      tui: {
        showToast: async () => {
          await Promise.resolve();
        },
      },
    } as unknown as OpencodeClient;
    const hooks = await GuardPlugin(
      { client, directory: dir() },
      {
        ...deps(),
        argv: ["bun", "/$bunfs/root/src/index.js", "run", ...flag, "go"],
      },
    );
    await hooks.config({ permission: { bash: "allow" } });
    await assert.rejects(
      hooks["tool.execute.before"](
        { tool: "bash", sessionID: "s", callID: "c" },
        { args: { command: "rm -rf build" } },
      ),
      /cannot ask/,
      flag.join(" "),
    );
  }
});

void test("opencode: a user deny on bash skips the asks, so the guard keeps denying", async () => {
  for (const permission of [
    "deny",
    { bash: { "rm *": "deny" } },
    { "*": "deny" },
  ]) {
    const client = {
      session: {
        get: async () => {
          await Promise.resolve();
          return { data: {} };
        },
        prompt: async () => {
          await Promise.resolve();
        },
      },
      tui: {
        showToast: async () => {
          await Promise.resolve();
        },
      },
    } as unknown as OpencodeClient;
    const hooks = await GuardPlugin({ client, directory: dir() }, deps());
    const cfg = { permission };
    await hooks.config(cfg);
    assert.deepEqual(cfg.permission, permission);
    await assert.rejects(
      hooks["tool.execute.before"](
        { tool: "bash", sessionID: "s", callID: "c" },
        { args: { command: "rm -rf ~/x" } },
      ),
      /cannot ask/,
    );
  }
});

void test("opencode and pi: a shell file edit gets the edit-tool reminder in the tool output, once", async () => {
  const mockClient = {
    session: {
      get: async () => {
        await Promise.resolve();
        return null;
      },
      prompt: async () => {
        await Promise.resolve();
      },
    },
    tui: {
      showToast: async () => {
        await Promise.resolve();
      },
    },
  } as unknown as OpencodeClient;
  const hooks = await GuardPlugin(
    { client: mockClient, directory: dir() },
    deps(),
  );
  const output = {
    args: { command: "sed -i 's/a/b/' f.txt" },
    output: "done",
  };
  await hooks["tool.execute.before"](
    { tool: "bash", sessionID: "e", callID: "c1" },
    output,
  );
  await hooks["tool.execute.after"](
    { tool: "bash", sessionID: "e", callID: "c1", args: output.args },
    output,
  );
  assert.match(
    output.output,
    /^done\n\nEdit files with the harness's edit tool/,
  );
  const { handlers, api } = fakePi();
  guardExtension(api, deps());
  const ctx: PiContext = {
    cwd: dir(),
    sessionManager: { getSessionId: () => "e" },
    ui: {
      confirm: async () => {
        await Promise.resolve();
        return true;
      },
      notify: () => {
        /* noop */
      },
    },
  };
  const call = async (id: string) => {
    await Promise.resolve();
    const fn = handlers.tool_call;
    return fn?.(
      {
        toolName: "bash",
        toolCallId: id,
        input: { command: "echo x > notes.md" },
      },
      ctx,
    );
  };
  const result = async (id: string) => {
    const fn = handlers.tool_result;
    return (await fn?.(
      { toolName: "bash", toolCallId: id, input: {}, content: [] },
      ctx,
    )) as { content?: { text?: string }[] } | undefined;
  };
  await call("t1");
  const res1 = await result("t1");
  assert.match(res1?.content?.[0]?.text ?? "", /edit tool/);
  await call("t2");
  assert.equal(await result("t2"), undefined);
});

void test("opencode: a failing make check on idle is sent back once", async () => {
  const sent: { body: { parts: { text: string; type: string }[] } }[] = [];
  const client = {
    session: {
      get: async () => {
        await Promise.resolve();
        return null;
      },
      prompt: async (p: {
        body: { parts: { text: string; type: string }[] };
      }) => {
        await Promise.resolve();
        sent.push(p);
      },
    },
    tui: {
      showToast: async () => {
        await Promise.resolve();
      },
    },
  } as unknown as OpencodeClient;
  const hooks = await GuardPlugin(
    { client, directory: dir({ Makefile: "check:\n\t@false\n" }) },
    deps(),
  );
  const idle = () =>
    hooks.event({
      event: { type: "session.idle", properties: { sessionID: "s" } },
    });
  await forced(async () => {
    await idle();
    await idle();
  });
  assert.equal(sent.length, 1);
  assert.ok(sent[0]);
  const msg0 = sent[0] as { body: { parts: { text: string }[] } };
  const part0 = msg0.body.parts[0];
  assert.ok(part0);
  assert.match(part0.text, /make check failed/);
});

void test("opencode: a subagent's idle session (it has a parent) runs no check", async () => {
  const sent: unknown[] = [];
  const client = {
    session: {
      get: async () => {
        await Promise.resolve();
        return { data: { parentID: "p" } };
      },
      prompt: async (p: unknown) => {
        await Promise.resolve();
        sent.push(p);
      },
    },
    tui: {
      showToast: async () => {
        await Promise.resolve();
      },
    },
  } as unknown as OpencodeClient;
  const hooks = await GuardPlugin(
    { client, directory: dir({ Makefile: "check:\n\t@false\n" }) },
    deps(),
  );
  await hooks.event({
    event: { type: "session.idle", properties: { sessionID: "child" } },
  });
  assert.equal(sent.length, 0);
});

void test("opencode and pi: a docs-only change runs no check on idle or settle; a code change does", async () => {
  const repo = (): string => {
    const cwd = dir({ Makefile: "check:\n\t@false\n", "a.py": "a = 1\n" });
    const git = (...args: readonly string[]) =>
      execFileSync(
        "git",
        ["-c", "user.email=a@b", "-c", "user.name=a", ...args],
        { cwd, stdio: "ignore" },
      );
    git("init", "-q");
    git("add", ".");
    git("commit", "-qm", "init");
    writeFileSync(join(cwd, "README.md"), "# docs\n");
    return cwd;
  };
  Object.assign(process.env, {
    CLAUDE_PLUGIN_DATA: dir(),
    GUARD_STOP_CHECK: "force",
  });
  try {
    const sent: unknown[] = [];
    const docs = repo();
    const client = {
      session: {
        get: async () => {
          await Promise.resolve();
          return null;
        },
        prompt: async (p: unknown) => {
          await Promise.resolve();
          sent.push(p);
        },
      },
      tui: {
        showToast: async () => {
          await Promise.resolve();
        },
      },
    } as unknown as OpencodeClient;
    const hooks = await GuardPlugin({ client, directory: docs }, deps());
    await hooks.event({
      event: { type: "session.idle", properties: { sessionID: "s" } },
    });
    const { handlers, sent: piSent, api } = fakePi();
    guardExtension(api, deps());
    const piCtx: PiContext = {
      cwd: docs,
      ui: {
        confirm: async () => {
          await Promise.resolve();
          return true;
        },
        notify: () => {
          /* noop */
        },
      },
    };
    await handlers.agent_settled?.({ aborted: false }, piCtx);
    assert.equal(sent.length + piSent.length, 0);
    const code = repo();
    writeFileSync(join(code, "a.py"), "a = 2\n");
    await handlers.agent_settled?.({ aborted: false }, { ...piCtx, cwd: code });
    assert.match(piSent[0] ?? "", /make check failed/);
  } finally {
    delete process.env.CLAUDE_PLUGIN_DATA;
    delete process.env.GUARD_STOP_CHECK;
  }
});

void test("opencode: a registered run without a valid result.json is sent the result gate on every idle, with no cap in an unattended run", async () => {
  await registeredRun(resultManifest(), async (cwd) => {
    const sent: string[] = [];
    const hooks = await GuardPlugin(
      { client: ocClient(sent), directory: cwd },
      trusted(),
    );
    for (let i = 0; i < 3; i++) await idle(hooks);
    assert.equal(sent.length, 3);
    assert.match(
      sent[0] ?? "",
      /^Run result gate \(block 1; an unattended run's stop stays blocked[\s\S]*Fix the result file/,
    );
    assert.match(sent[1] ?? "", /^Run result gate \(block 2; /);
    assert.match(sent[2] ?? "", /^Run result gate \(block 3; /);
  });
});

void test("pi: deny blocks, ask confirms through the UI and blocks without one", async () => {
  const { handlers, api } = fakePi();
  guardExtension(api, deps());
  const cwd = dir({ "uv.lock": "" });
  const ctx = (confirm?: boolean): PiContext => ({
    cwd,
    hasUI: confirm !== undefined,
    ui: {
      confirm: async () => {
        await Promise.resolve();
        return confirm ?? false;
      },
      notify: () => {
        /* noop */
      },
    },
    sessionManager: { getSessionId: () => "s" },
  });
  const call = async (command: string, c: PiContext) => {
    const fn = handlers.tool_call;
    return (await fn?.(
      { toolName: "bash", toolCallId: "t", input: { command } },
      c,
    )) as { block?: boolean; reason?: string } | undefined;
  };
  const res1 = await call("pip install x", ctx());
  assert.match(res1?.reason ?? "", /uses uv/);
  assert.equal(await call("rm -rf ~/x", ctx(true)), undefined);
  assert.equal((await call("rm -rf ~/x", ctx(false)))?.block, true);
  assert.equal((await call("rm -rf ~/x", ctx()))?.block, true);
});

void test("opencode and pi: GUARD_UNATTENDED turns a risky ask into a deny, even with a UI that would confirm", async () => {
  const env: NodeJS.ProcessEnv = { GUARD_UNATTENDED: "1" };
  const mockClient = {
    session: {
      get: async () => {
        await Promise.resolve();
        return null;
      },
      prompt: async () => {
        await Promise.resolve();
      },
    },
    tui: {
      showToast: async () => {
        await Promise.resolve();
      },
    },
  } as unknown as OpencodeClient;
  const oc = await GuardPlugin(
    { client: mockClient, directory: dir() },
    { ...deps(), env },
  );
  await assert.rejects(
    oc["tool.execute.before"](
      { tool: "bash", sessionID: "s", callID: "c" },
      { args: { command: "rm -rf ~/x" } },
    ),
    /Unattended run/,
  );
  const { handlers, api } = fakePi();
  guardExtension(api, { ...deps(), env });
  const ctx: PiContext = {
    cwd: dir(),
    hasUI: true,
    ui: {
      confirm: async () => {
        await Promise.resolve();
        return true;
      },
      notify: () => {
        /* noop */
      },
    },
    sessionManager: { getSessionId: () => "s" },
  };
  const blocked = (await handlers.tool_call?.(
    { toolName: "bash", toolCallId: "t", input: { command: "rm -rf ~/x" } },
    ctx,
  )) as { block?: boolean; reason?: string } | undefined;
  assert.ok(blocked);
  assert.equal(blocked.block, true);
  assert.match(blocked.reason ?? "", /Unattended run/);
});

void test("opencode and pi: GUARD_TRACEPARENT adds trace_id and span_id to the events file line, a malformed one adds neither", async () => {
  const tp = "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01";
  const lines = (file: string): EventFileLine[] =>
    readFileSync(file, "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as EventFileLine);

  const cases: readonly (readonly [
    string,
    readonly [string | undefined, string | undefined],
  ])[] = [
    [tp, ["4bf92f3577b34da6a3ce929d0e0e4736", "00f067aa0ba902b7"]],
    [tp.toUpperCase(), [undefined, undefined]],
  ];
  for (const [value, want] of cases) {
    const ocFile = join(dir(), "events.jsonl");
    const mockClient = {
      session: {
        get: async () => {
          await Promise.resolve();
          return null;
        },
        prompt: async () => {
          await Promise.resolve();
        },
      },
      tui: {
        showToast: async () => {
          await Promise.resolve();
        },
      },
    } as unknown as OpencodeClient;
    const oc = await GuardPlugin(
      { client: mockClient, directory: dir() },
      {
        ...deps(),
        env: { AGENT_RUN_EVENTS_FILE: ocFile, GUARD_TRACEPARENT: value },
      },
    );
    await assert.rejects(
      oc["tool.execute.before"](
        { tool: "bash", sessionID: "s", callID: "c" },
        { args: { command: 'git commit -m "bad title"' } },
      ),
      /Conventional/,
    );
    const piFile = join(dir(), "events.jsonl");
    const { handlers, api } = fakePi();
    guardExtension(api, {
      ...deps(),
      env: { AGENT_RUN_EVENTS_FILE: piFile, GUARD_TRACEPARENT: value },
    });
    const blocked = (await handlers.tool_call?.(
      {
        toolName: "bash",
        toolCallId: "t",
        input: { command: 'git commit -m "bad title"' },
      },
      {
        cwd: dir(),
        hasUI: false,
        sessionManager: { getSessionId: () => "s" },
        ui: {
          confirm: async () => {
            await Promise.resolve();
            return true;
          },
          notify: () => {
            /* noop */
          },
        },
      },
    )) as { block?: boolean } | undefined;
    assert.equal(blocked?.block, true);
    for (const file of [ocFile, piFile]) {
      const line = lines(file)[0];
      assert.equal(line?.decision, "deny");
      assert.deepEqual([line.trace_id, line.span_id], want, `${file} ${value}`);
    }
  }
});

void test("pi: the default emit sends the guard.decision OTLP record with traceId and spanId", async () => {
  const sent: OtelExportBody[] = [];
  const keys = [
    "GUARD_OTEL",
    "OTEL_EXPORTER_OTLP_ENDPOINT",
    "GUARD_OTEL_EXPORTER_OTLP_ENDPOINT",
    "GUARD_TRACEPARENT",
    "AGENT_RUN_EVENTS_FILE",
  ];
  const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  const realFetch = globalThis.fetch;
  Object.assign(process.env, {
    GUARD_OTEL: "",
    OTEL_EXPORTER_OTLP_ENDPOINT: "",
    GUARD_OTEL_EXPORTER_OTLP_ENDPOINT: "http://collector.invalid",
    GUARD_TRACEPARENT:
      "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01",
    AGENT_RUN_EVENTS_FILE: "",
  });
  globalThis.fetch = (async (_: unknown, init: { body: string }) => {
    await Promise.resolve();
    sent.push(JSON.parse(init.body) as OtelExportBody);
    return { ok: true } as Response;
  }) as typeof fetch;

  try {
    const { handlers, api } = fakePi();
    const rest = { ...deps() };
    Reflect.deleteProperty(rest, "emit");
    guardExtension(api, rest);
    const blocked = (await handlers.tool_call?.(
      {
        toolName: "bash",
        toolCallId: "t",
        input: { command: 'git commit -m "bad title"' },
      },
      {
        cwd: dir(),
        hasUI: false,
        sessionManager: { getSessionId: () => "s" },
        ui: {
          confirm: async () => {
            await Promise.resolve();
            return true;
          },
          notify: () => {
            /* noop */
          },
        },
      },
    )) as { block?: boolean } | undefined;
    assert.equal(blocked?.block, true);
    for (let i = 0; i < 50 && !sent.length; i++) {
      await new Promise((r) => setTimeout(r, 10));
    }
  } finally {
    globalThis.fetch = realFetch;
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) {
        Reflect.deleteProperty(process.env, k);
      } else {
        process.env[k] = v;
      }
    }
  }
  const rec = sent
    .flatMap((b) => b.resourceLogs[0]?.scopeLogs[0]?.logRecords ?? [])
    .find((r) => r.body.stringValue === "guard.decision");
  assert.deepEqual(
    [rec?.traceId, rec?.spanId],
    ["4bf92f3577b34da6a3ce929d0e0e4736", "00f067aa0ba902b7"],
  );
});

void test("pi: every ask outcome is logged as guard.ask_result with its class; no UI is unavailable via no-ui", async () => {
  const { handlers, api } = fakePi();
  const events: [string, unknown, unknown, unknown][] = [];
  guardExtension(api, {
    ...deps(),
    emit: async (event, attrs) => {
      await Promise.resolve();
      events.push([event, attrs.result, attrs.via, attrs.cmd_class]);
    },
  });
  const cwd = dir();
  const ctx = (confirm?: boolean): PiContext => ({
    cwd,
    hasUI: confirm !== undefined,
    ui: {
      confirm: async () => {
        await Promise.resolve();
        return confirm ?? false;
      },
      notify: () => {
        /* noop */
      },
    },
    sessionManager: { getSessionId: () => "s" },
  });
  const call = async (c: PiContext) => {
    const fn = handlers.tool_call;
    return (await fn?.(
      { toolName: "bash", toolCallId: "t", input: { command: "rm -rf ~/x" } },
      c,
    )) as { reason?: string } | undefined;
  };
  await call(ctx(true));
  assert.match(
    (await call(ctx(false)))?.reason ?? "",
    /The user denied this command/,
  );
  assert.match((await call(ctx()))?.reason ?? "", /No UI to confirm/);
  assert.deepEqual(
    events.filter(([e]) => e === "guard.ask_result"),
    [
      ["guard.ask_result", "allow", undefined, "files"],
      ["guard.ask_result", "deny", undefined, "files"],
      ["guard.ask_result", "unavailable", "no-ui", "files"],
    ],
  );
});

void test("pi: ask confirms pass timeout option and handle timeout vs deny vs allow", async () => {
  const { handlers, api } = fakePi();
  const events: [string, unknown, unknown][] = [];
  guardExtension(api, {
    ...deps(),
    emit: async (event, attrs) => {
      await Promise.resolve();
      events.push([event, attrs.result, attrs.waitMs !== undefined]);
    },
  });
  const cwd = dir();
  let capturedOpts: { signal?: AbortSignal; timeout?: number } | undefined;

  const makeCtx = (
    confirmFn: (
      title: string,
      msg?: string,
      opts?: { signal?: AbortSignal; timeout?: number },
    ) => Promise<boolean | undefined>,
  ): PiContext => ({
    cwd,
    hasUI: true,
    ui: {
      confirm: async (title, msg, opts) => {
        capturedOpts = opts;
        return confirmFn(title, msg, opts);
      },
      notify: () => {
        /* noop */
      },
    },
    sessionManager: { getSessionId: () => "s" },
  });

  const call = async (c: PiContext) => {
    const fn = handlers.tool_call;
    return (await fn?.(
      { toolName: "bash", toolCallId: "t", input: { command: "rm -rf ~/x" } },
      c,
    )) as { block?: boolean; reason?: string } | undefined;
  };

  // 1. By default, passes { timeout: 60000 }
  // When confirm returns undefined (timeout), records "timeout" and returns block with "No answer"
  capturedOpts = undefined;
  const timeoutRes = await call(
    makeCtx(async () => {
      await Promise.resolve();
      return undefined;
    }),
  );
  assert.deepEqual(capturedOpts, { timeout: 60000 });
  assert.equal(timeoutRes?.block, true);
  assert.match(
    timeoutRes.reason ?? "",
    /No answer: nobody confirmed this command within 60s/,
  );

  // 2. When confirm returns false (explicit deny), records "deny" and returns block with "user denied"
  const denyRes = await call(
    makeCtx(async () => {
      await Promise.resolve();
      return false;
    }),
  );
  assert.equal(denyRes?.block, true);
  assert.match(denyRes.reason ?? "", /The user denied this command/);

  // 3. When confirm returns true (allow), records "allow" and does not block
  const allowRes = await call(
    makeCtx(async () => {
      await Promise.resolve();
      return true;
    }),
  );
  assert.equal(allowRes, undefined);

  // 4. GUARD_ASK_TIMEOUT_MS=0 passes undefined for timeout
  const oldEnv = process.env.GUARD_ASK_TIMEOUT_MS;
  try {
    process.env.GUARD_ASK_TIMEOUT_MS = "0";
    capturedOpts = undefined;
    await call(
      makeCtx(async () => {
        await Promise.resolve();
        return true;
      }),
    );
    assert.equal(capturedOpts, undefined);
  } finally {
    if (oldEnv === undefined) delete process.env.GUARD_ASK_TIMEOUT_MS;
    else process.env.GUARD_ASK_TIMEOUT_MS = oldEnv;
  }

  assert.deepEqual(
    events.filter(([e]) => e === "guard.ask_result").map(([, res]) => res),
    ["timeout", "deny", "allow", "allow"],
  );
});

void test("pi: a failing make check on settle is sent back once, an aborted run is left alone", async () => {
  const { handlers, sent, api } = fakePi();
  guardExtension(api, deps());
  const ctx: PiContext = {
    cwd: dir({ Makefile: "check:\n\t@false\n" }),
    ui: {
      confirm: async () => {
        await Promise.resolve();
        return true;
      },
      notify: () => {
        /* noop */
      },
    },
  };
  await forced(async () => {
    await handlers.agent_settled?.({ aborted: true }, ctx);
    await handlers.agent_settled?.({ aborted: false }, ctx);
    await handlers.agent_settled?.({ aborted: false }, ctx);
  });
  assert.equal(sent.length, 1);
  assert.match(sent[0] ?? "", /make check failed/);
});

void test("pi: a registered run without a valid result.json is sent the result gate on every settle, with no cap in an unattended run", async () => {
  await registeredRun(resultManifest(), async (cwd) => {
    const { handlers, sent, api } = fakePi();
    guardExtension(api, trusted());
    for (let i = 0; i < 3; i++) {
      await handlers.agent_settled?.({ aborted: false }, piCtx(cwd));
    }
    assert.equal(sent.length, 3);
    assert.match(sent[0] ?? "", /^Run result gate \(block 1; /);
    assert.match(sent[1] ?? "", /^Run result gate \(block 2; /);
    assert.match(sent[2] ?? "", /^Run result gate \(block 3; /);
  });
});

void test("opencode and pi: a registered run that names a checker is sent the result gate on every idle and settle, with no cap", async () => {
  const checker = checkerFile("export const resultErrors = () => []");
  await registeredRun(resultManifest(checker), async (cwd) => {
    const sentOc: string[] = [];
    const hooks = await GuardPlugin(
      { client: ocClient(sentOc), directory: cwd },
      trusted(),
    );
    for (let i = 0; i < 4; i++) await idle(hooks);
    assert.equal(sentOc.length, 4);
    assert.match(
      sentOc[3] ?? "",
      /^Run result gate \(block 4; the registration names a result checker/,
    );

    const { handlers, sent, api } = fakePi();
    guardExtension(api, trusted());
    for (let i = 0; i < 4; i++) {
      await handlers.agent_settled?.({ aborted: false }, piCtx(cwd));
    }
    assert.equal(sent.length, 4);
    assert.match(sent[3] ?? "", /^Run result gate \(block 8; /);
  });
});

void test("bridge: a stop with no session id keys its cap on the host's own pid", async () => {
  const guard = createGuard({ harness: "test", deps: trusted() });
  const data = dir();
  const cwd = dir();
  await withEnv(
    { AGENT_RUN_ID: "run-1", CLAUDE_PLUGIN_DATA: data },
    async () => {
      assert.match((await guard.stop({ cwd })) ?? "", /block 1 of 2/);
    },
  );
  const key = `registration:${cwd}:${String(process.pid)}`;
  assert.deepEqual(readdirSync(join(data, "result-gate")), [
    `${createHash("sha256").update(key).digest("hex").slice(0, 16)}.txt`,
  ]);
});

void test("bridge: an internal error in strict mode is a reason, not null", async () => {
  const checker = checkerFile("export const resultErrors = () => []");
  const make = (manifest: string) => {
    const spawn = () => {
      throw new Error("spawn exploded");
    };
    // the gate reports its own error through emit, which throws: that escapes the gate's catch and stopCheck, so
    // only the bridge's own catch can answer
    const emit = () => {
      throw new Error("emit exploded");
    };
    return {
      manifest,
      guard: createGuard({
        harness: "test",
        deps: { ...trusted(), spawnSync: spawn, emit },
      }),
    };
  };
  const strict = make(resultManifest(checker));
  await registeredRun(strict.manifest, async (cwd) => {
    assert.match(
      (await strict.guard.stop({ cwd })) ?? "",
      /^Run result gate: could not check the result for run run-1 \(internal error\); the registration names a result checker, so the stop stays blocked\.$/,
    );
  });
  const plain = make(resultManifest());
  await registeredRun(plain.manifest, async (cwd) => {
    assert.match(
      (await plain.guard.stop({ cwd })) ?? "",
      /^Run result gate: could not check the result for run run-1 \(internal error\); an unattended run never fails open, so the stop stays blocked\.$/,
    );
  });
  // an attended run still fails open
  const attended = make(resultManifest());
  await registeredRun(
    attended.manifest,
    async (cwd) => {
      assert.equal(await attended.guard.stop({ cwd }), null);
    },
    { AGENT_RUN_MODE: "attended" },
  );
});

void test("opencode and pi: a throwing gate in an unattended run is sent the unattended reason, an attended run nothing", async () => {
  const throwing = () => {
    throw new Error("spawn exploded");
  };
  const unattendedReason =
    /^Run result gate: could not check the result for run run-1 \(spawn exploded\); an unattended run never fails open, so the stop stays blocked\.$/;
  const send = async (cwd: string) => {
    const sentOc: string[] = [];
    const hooks = await GuardPlugin(
      { client: ocClient(sentOc), directory: cwd },
      { ...trusted(), spawnSync: throwing },
    );
    for (let i = 0; i < 3; i++) await idle(hooks);
    const { handlers, sent, api } = fakePi();
    guardExtension(api, { ...trusted(), spawnSync: throwing });
    for (let i = 0; i < 3; i++) {
      await handlers.agent_settled?.({ aborted: false }, piCtx(cwd));
    }
    return { sent, sentOc };
  };
  await registeredRun(resultManifest(), async (cwd) => {
    const { sent, sentOc } = await send(cwd);
    // no cap on a failed check
    assert.equal(sentOc.length, 3);
    assert.equal(sent.length, 3);
    for (const m of [...sentOc, ...sent]) assert.match(m, unattendedReason);
  });
  await registeredRun(
    resultManifest(),
    async (cwd) => {
      const attended = await send(cwd);
      assert.equal(attended.sentOc.length, 0);
      assert.equal(attended.sent.length, 0);
    },
    { AGENT_RUN_MODE: "attended" },
  );
});
