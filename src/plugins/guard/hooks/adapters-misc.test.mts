import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, writeFileSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, afterEach, test } from "node:test";
import { createGuard } from "../adapters/bridge.mjs";
import { fakeOpencode } from "../adapters/opencode-fake.mjs";
import { guardCall } from "../adapters/opencode.mjs";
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
// The synthetic messages an opencode session gets back from `n` idles.
const ocIdles = async (
  cwd: string,
  d: GuardDeps,
  n: number,
): Promise<string[]> => {
  const oc = await fakeOpencode(cwd, d);
  for (let i = 0; i < n; i++) await oc.idle();
  oc.dispose();
  return oc.synthetic.map((m) => m.text);
};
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

void test("opencode: a denied command throws, a plain one passes, a risky one asks through opencode's prompt", async () => {
  const oc = await fakeOpencode(dir({ "uv.lock": "" }), deps());
  await assert.rejects(
    oc.before({ input: { command: "pip install x" } }),
    /uses uv/,
  );
  await oc.before({ input: { command: "ls" } });
  assert.equal(oc.asked.length, 0);
  await oc.before({ input: { command: "rm -rf ~/x" } });
  assert.equal(oc.asked.length, 1);
  assert.equal(oc.asked[0]?.action, "guard");
  assert.deepEqual(oc.asked[0].source, {
    type: "tool",
    messageID: "m1",
    id: "c1",
  });
  assert.match(oc.asked[0].message ?? "", /Risky command/);
  // a compound form asks too: the plugin asks itself, so no prefix has to match
  await oc.before({ input: { command: "cd . && rm -rf build" }, id: "c2" });
  assert.equal(oc.asked.length, 2);
  oc.dispose();
});

void test("opencode: a rejected ask fails the call with the rejection and the reason; each answer is a guard.ask_result", async () => {
  const events: [string, Record<string, unknown>][] = [];
  const d = {
    ...deps(),
    emit: (event: string, attrs: Record<string, unknown>) => {
      events.push([event, attrs]);
    },
  };
  const oc = await fakeOpencode(dir(), d, "reject");
  await assert.rejects(
    oc.before({ input: { command: "rm -rf ~/x" } }),
    /^Error: The user rejected this request\.\n[\s\S]*Risky command/,
  );
  oc.answer = "once";
  await oc.before({ input: { command: "rm -rf ~/x" }, id: "c2" });
  const results = events
    .filter(([e]) => e === "guard.ask_result")
    .map(([, a]) => [a.result, a.tool, a.session_id]);
  assert.deepEqual(results, [
    ["deny", "shell", "s"],
    ["allow", "shell", "s"],
  ]);
  oc.dispose();
});

void test("opencode: an ask nobody answers is rejected after the timeout, parked and not refused", async () => {
  const events: [string, Record<string, unknown>][] = [];
  const oc = await fakeOpencode(
    dir(),
    {
      ...deps(),
      askTimeoutMs: 20,
      emit: (event: string, attrs: Record<string, unknown>) => {
        events.push([event, attrs]);
      },
    },
    "pending",
  );
  await assert.rejects(
    oc.before({ input: { command: "rm -rf ~/x" } }),
    /^Error: No answer: nobody confirmed this command within 0\.02s, so this call \(rm -rf ~\/x\) was not run; other calls still run\. This is not a refusal\.[\s\S]*Risky command/,
  );
  assert.equal(oc.replies.length, 1);
  assert.equal(oc.replies[0]?.decision, "reject");
  assert.equal(oc.replies[0].requestID, oc.asked[0]?.id);
  assert.deepEqual(
    events.filter(([e]) => e === "guard.ask_result").map(([, a]) => a.result),
    ["timeout"],
  );
  oc.dispose();
});

void test("opencode: an answered ask clears its timer, so no reply is sent later", async () => {
  const oc = await fakeOpencode(dir(), { ...deps(), askTimeoutMs: 20 });
  await oc.before({ input: { command: "rm -rf ~/x" } });
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(oc.replies.length, 0);
  oc.dispose();
});

void test("opencode: a hook that fails to register leaves the guard enforcing and is told once per session", async (t) => {
  const logged = t.mock.method(console, "error", () => undefined);
  const oc = await fakeOpencode(dir({ "uv.lock": "" }), deps(), "once", [
    "prompt",
  ]);
  await assert.rejects(
    oc.before({ input: { command: "pip install requests" }, id: "c0" }),
    /uv/,
  );
  await oc.before({ input: { command: "ls" } });
  assert.match(
    await oc.after({ input: { command: "ls" } }),
    /Guard is degraded in this opencode: the prompt hook did not register \(unknown hook prompt\)\. Tell the user\./,
  );
  await oc.before({ input: { command: "ls" }, id: "c2" });
  assert.equal(await oc.after({ input: { command: "ls" }, id: "c2" }), "");
  assert.equal(logged.mock.callCount(), 1);
  oc.dispose();
});

void test("opencode: a finished turn the idle hook never saw says the stop check is off; one it saw says nothing", async (t) => {
  t.mock.method(console, "error", () => undefined);
  const silent = await fakeOpencode(dir(), deps());
  await silent.emit({
    type: "session.execution.succeeded",
    data: { sessionID: "s" },
  });
  await silent.before({ input: { command: "ls" } });
  assert.match(
    await silent.after({ input: { command: "ls" } }),
    /the stop check is off: opencode's experimental\.idle hook did not run/,
  );
  silent.dispose();

  const held = await fakeOpencode(dir(), {
    ...deps(),
    env: { GUARD_STOP_CHECK: "off" },
  });
  await held.idle("s");
  await held.emit({
    type: "session.execution.succeeded",
    data: { sessionID: "s" },
  });
  await held.before({ input: { command: "ls" } });
  assert.equal(await held.after({ input: { command: "ls" } }), "");
  held.dispose();
});

void test("opencode: the v2 tools reach the guard under the names and arguments its rules read", () => {
  assert.deepEqual(guardCall("shell", { command: "ls", workdir: "a" }), {
    tool: "bash",
    input: { command: "ls", workdir: "a" },
  });
  assert.deepEqual(guardCall("patch", { patchText: "*** Begin Patch" }), {
    tool: "apply_patch",
    input: { input: "*** Begin Patch" },
  });
  assert.deepEqual(guardCall("skill", { id: "ship" }), {
    tool: "skill",
    input: { name: "ship" },
  });
  assert.deepEqual(
    guardCall("subagent", { agent: "scout", prompt: "p", model: "a/b" }),
    {
      tool: "task",
      input: {
        subagent_type: "scout",
        model: "a/b",
        prompt: "p",
        description: undefined,
      },
    },
  );
  assert.deepEqual(guardCall("Edit", { path: "f" }), {
    tool: "edit",
    input: { path: "f" },
  });
});

void test("opencode and pi: a shell file edit gets the edit-tool reminder in the tool output, once", async () => {
  const oc = await fakeOpencode(dir(), deps());
  const input = { command: "sed -i 's/a/b/' f.txt" };
  await oc.before({ input, sessionID: "e" });
  assert.match(
    await oc.after({ input, sessionID: "e" }),
    /^Edit files with the harness's edit tool/,
  );
  oc.dispose();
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

void test("opencode: a failing make check on idle is sent back once, as a synthetic message", async () => {
  let sent: string[] = [];
  await forced(async () => {
    sent = await ocIdles(dir({ Makefile: "check:\n\t@false\n" }), deps(), 2);
  });
  assert.equal(sent.length, 1);
  assert.match(sent[0] ?? "", /make check failed/);
});

void test("opencode: a subagent's idle session (it has a parent) runs no check", async () => {
  const oc = await fakeOpencode(
    dir({ Makefile: "check:\n\t@false\n" }),
    deps(),
  );
  oc.sessions.set("child", { parentID: "p" });
  await forced(() => oc.idle("child"));
  assert.equal(oc.synthetic.length, 0);
  oc.dispose();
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
    const docs = repo();
    const sent = await ocIdles(docs, deps(), 1);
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
    const sent = await ocIdles(cwd, trusted(), 3);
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
  const oc = await fakeOpencode(dir(), { ...deps(), env });
  await assert.rejects(
    oc.before({ input: { command: "rm -rf ~/x" } }),
    /Unattended run/,
  );
  assert.equal(oc.asked.length, 0);
  oc.dispose();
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
    const oc = await fakeOpencode(dir(), {
      ...deps(),
      env: { AGENT_RUN_EVENTS_FILE: ocFile, GUARD_TRACEPARENT: value },
    });
    await assert.rejects(
      oc.before({ input: { command: 'git commit -m "bad title"' } }),
      /Conventional/,
    );
    oc.dispose();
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
    const sentOc = await ocIdles(cwd, trusted(), 4);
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
    const sentOc = await ocIdles(cwd, { ...trusted(), spawnSync: throwing }, 3);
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
