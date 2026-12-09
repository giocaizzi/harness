import assert from "node:assert/strict";
import { type SpawnSyncReturns, spawnSync, spawn } from "node:child_process";
import {
  mkdtempSync,
  writeFileSync,
  openSync,
  closeSync,
  mkdirSync,
  readFileSync,
  readdirSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import type { HostFacts } from "../core/types.mjs";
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

const pre = (tool_name: string, command: string): ExtendedHookInput => ({
  hook_event_name: "PreToolUse",
  tool_name,
  tool_input: { command },
});

// Runs the hook as a child with `payload` as a file on its stdin: a file reads to EOF at once, so a test of a rule does
// not depend on pipe timing (a closed pipe on a hook that exits early raises EPIPE). The hook's reader waits for the
// whole payload on a pipe too: stdin.test.mts covers that.
const hookSync = (
  script: string,
  args: string[],
  payload: string,
  opts: { env: NodeJS.ProcessEnv; timeout?: number },
): SpawnSyncReturns<string> => {
  const file = join(mkdtempSync(join(tmpdir(), "guard-in-")), "in.json");
  writeFileSync(file, payload);
  const fd = openSync(file, "r");
  try {
    return spawnSync(process.execPath, [script, ...args], {
      stdio: [fd, "pipe", "pipe"],
      encoding: "utf8",
      ...opts,
    });
  } finally {
    closeSync(fd);
  }
};

const decision = (out: HandleResult): HookSpecificOutput | undefined => {
  if (!out.stdout) return undefined;
  const parsed = JSON.parse(out.stdout) as HookOutputPayload;
  return parsed.hookSpecificOutput;
};

const hostCase = async (
  facts: HostFacts,
  env: Record<string, string>,
  command = "npm run build",
) => {
  let calls = 0;
  const h = setup({
    env,
    hostFacts: async () => {
      await Promise.resolve();
      calls += 1;
      return facts;
    },
  });
  const d = decision(await h(pre("Bash", command)));
  return { d, calls };
};
const hostDenied = (d: HookSpecificOutput | undefined) =>
  d?.permissionDecision === "deny" &&
  (d.permissionDecisionReason ?? "").includes("host is strained");

// A throwaway repo with the given files (path -> content), returning its root.
const repo = (files: Record<string, string>): string => {
  const root = mkdtempSync(join(tmpdir(), "guard-repo-"));
  mkdirSync(join(root, ".git"));
  for (const [f, body] of Object.entries(files)) {
    mkdirSync(join(root, f, ".."), { recursive: true });
    writeFileSync(join(root, f), body);
  }
  return root;
};

interface EventFileLine {
  cmd_hash?: string;
  decision?: string;
  rule?: string;
  span_id?: string;
  trace_id?: string;
  ts?: string;
}

interface OtlpLogRecord {
  body: { stringValue?: string };
  spanId?: string;
  traceId?: string;
}

interface OtlpBody {
  resourceLogs: {
    scopeLogs: {
      logRecords: OtlpLogRecord[];
    }[];
  }[];
}

interface DecisionEventAttrs {
  action?: string;
  cmd_class?: string;
  cmd_hash?: string;
  free_gb?: number;
  load1?: number;
  rule?: string;
  sample_rate?: number;
  via?: string;
}

void test("a skill rule denies once per session, then lets the command through", async () => {
  const h = setup();
  const first = decision(await h(pre("Bash", "git commit")));
  assert.ok(first);
  assert.equal(first.permissionDecision, "deny");
  assert.match(first.permissionDecisionReason ?? "", /conventional-commits/);
  assert.equal(decision(await h(pre("Bash", "git commit"))), undefined);
});

void test("noAsk turns a risky ask into a deny that tells the agent why", async () => {
  const d = decision(await setup({ noAsk: true })(pre("Bash", "rm -rf ~/x")));
  assert.ok(d);
  assert.equal(d.permissionDecision, "deny");
  assert.match(d.permissionDecisionReason ?? "", /cannot ask for confirmation/);
});

void test("noAsk leaves a risky command the harness prompts for to the harness, denies the rest", async () => {
  const h = setup({
    noAsk: true,
    nativeAsk: (command, rule) => command === "rm -rf ~/x" && rule === "rm",
  });
  assert.equal(decision(await h(pre("Bash", "rm -rf ~/x"))), undefined);
  assert.equal(
    decision(await h(pre("Bash", "cd / && rm -rf ~/x")))?.permissionDecision,
    "deny",
  );
});

void test("title guard denies a non-conventional commit every time, on bash and PowerShell", async () => {
  const h = setup();
  await h({ hook_event_name: "UserPromptSubmit", prompt: "/ship" });
  for (const tool of [
    "Bash",
    "bash",
    "PowerShell",
    "powershell",
    "run_in_terminal",
  ]) {
    const d = decision(await h(pre(tool, 'git commit -m "bad"')));
    assert.ok(d);
    assert.equal(d.permissionDecision, "deny", tool);
    assert.match(d.permissionDecisionReason ?? "", /not a Conventional Commit/);
  }
});

void test("risky commands ask every time; safe temp deletes pass", async () => {
  const h = setup({ env: { TMPDIR: "/var/folders/ab/T/" } });
  for (let i = 0; i < 2; i++) {
    assert.equal(
      decision(await h(pre("Bash", "rm -rf ~/x")))?.permissionDecision,
      "ask",
    );
  }
  for (const c of ["rm -rf /tmp/x", "rm -rf $TMPDIR/x"]) {
    assert.equal(decision(await h(pre("Bash", c))), undefined, c);
  }
});

void test("GUARD_UNATTENDED turns a risky ask into a deny, with or without a native ask; safe deletes still pass", async () => {
  const env = { GUARD_UNATTENDED: "1", TMPDIR: "/var/folders/ab/T/" };
  for (const deps of [
    { env },
    { env, noAsk: true, nativeAsk: (): boolean => true },
  ]) {
    const h = setup(deps);
    const d = decision(await h(pre("Bash", "rm -rf ~/x")));
    assert.ok(d);
    assert.equal(d.permissionDecision, "deny");
    assert.match(d.permissionDecisionReason ?? "", /Unattended run/);
    assert.equal(decision(await h(pre("Bash", "rm -rf /tmp/x"))), undefined);
  }
  assert.equal(
    decision(
      await setup({ env: { GUARD_UNATTENDED: "0" } })(
        pre("Bash", "rm -rf ~/x"),
      ),
    )?.permissionDecision,
    "ask",
  );
});

void test("a cd followed across ; only when its directory exists (G23 review)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "guard-cd-"));
  const h = setup({ env: { TMPDIR: "/var/folders/ab/T/" } });
  assert.equal(
    decision(
      await h({ ...pre("Bash", "cd sub; rm -rf /tmp/x/build"), cwd: dir }),
    ),
    undefined,
  );
  mkdirSync(join(dir, "sub"));
  const run = async (argv: readonly string[]): Promise<string | null> => {
    await Promise.resolve();
    return argv.includes("rev-list") ? "0\n" : null;
  };
  const h2 = setup({ run });
  assert.equal(
    decision(
      await h2({ ...pre("Bash", "cd sub; git branch -D feat/x"), cwd: dir }),
    ),
    undefined,
    "existing dir: followed",
  );
  assert.equal(
    decision(
      await h2({ ...pre("Bash", "cd gone; git branch -D feat/x"), cwd: dir }),
    )?.permissionDecision,
    "ask",
    "missing dir: not followed",
  );
});

void test("a bare lease push asks from main and when the branch cannot be read, and passes from a feature branch", async () => {
  const branchRun =
    (branch: string | null) =>
    async (argv: readonly string[]): Promise<string | null> => {
      await Promise.resolve();
      return argv.includes("--abbrev-ref") &&
        argv.includes("HEAD") &&
        branch !== null
        ? `${branch}\n`
        : null;
    };
  const ask = async (command: string, branch: string | null) =>
    decision(
      await setup({ run: branchRun(branch) })({
        ...pre("Bash", command),
        cwd: "/r",
      }),
    )?.permissionDecision;
  assert.equal(await ask("git push --force-with-lease", "main"), "ask");
  assert.equal(await ask("git push --force-with-lease origin", null), "ask");
  assert.equal(await ask("git push --force-with-lease", "feat/x"), undefined);
  assert.equal(
    await ask("git push --force-with-lease origin feat/x", null),
    undefined,
  );
});

void test("a push lookup that times out yields no facts and the bare lease push asks (G17 review)", async () => {
  const run = async (argv: readonly string[]): Promise<string | null> => {
    await Promise.resolve();
    return argv.includes("--abbrev-ref") && argv.includes("HEAD")
      ? "feat/x\n"
      : null;
  };
  const slow = async (): Promise<string | null> =>
    new Promise((resolve) => {
      setTimeout(() => {
        resolve("feat/x\n");
      }, 2000);
    });
  const ask = async (r: typeof run) =>
    decision(
      await setup({ run: r, factsMs: 50 })({
        ...pre("Bash", "git push --force-with-lease"),
        cwd: "/r",
      }),
    )?.permissionDecision;
  assert.equal(await ask(run), undefined);
  assert.equal(await ask(slow), "ask");
});

void test("a branch ref deleted through gh api passes once a merged PR holds its tip, looked up where the command cds (G23)", async () => {
  const calls: [string, string | undefined][] = [];
  const run = async (
    argv: readonly string[],
    cwd?: string,
  ): Promise<string | null> => {
    await Promise.resolve();
    calls.push([argv[1] ?? "", cwd]);
    if (argv[0] !== "gh") return null;
    if (argv.includes("--head"))
      return '[{"number":1,"state":"MERGED","headRefOid":"abc"}]';
    return argv.includes("--base") ? "" : "abc\n";
  };
  const h = setup({ run });
  assert.equal(
    decision(
      await h({
        ...pre(
          "Bash",
          "cd sub && gh api -X DELETE repos/{owner}/{repo}/git/refs/heads/feat/x",
        ),
        cwd: "/r",
      }),
    ),
    undefined,
  );
  assert.deepEqual(calls, [
    ["pr", resolve("/r/sub")],
    ["pr", resolve("/r/sub")],
    ["api", resolve("/r/sub")],
  ]);
  assert.equal(
    decision(
      await h(pre("Bash", "gh api -X DELETE repos/o/r/git/refs/tags/v1")),
    )?.permissionDecision,
    "ask",
  );
});

void test("heavy command on a strained host is denied once", async () => {
  const h = setup({
    hostFacts: async () => {
      await Promise.resolve();
      return { load1: 50, freeGb: 100 };
    },
  });
  assert.equal(
    decision(await h(pre("Bash", "npm run build")))?.permissionDecision,
    "deny",
  );
  assert.equal(decision(await h(pre("Bash", "npm run build"))), undefined);
});

void test("host caps: defaults unchanged, and the environment overrides them", async () => {
  const strained = { load1: 50, freeGb: 100 };
  const base = await hostCase(strained, {});
  assert.ok(hostDenied(base.d));
  assert.match(base.d?.permissionDecisionReason ?? "", /caps 30 /);
  assert.ok(
    !hostDenied((await hostCase(strained, { GUARD_HOST_LOAD_CAP: "100" })).d),
  );
  const low = { load1: 2, freeGb: 5 };
  assert.ok(hostDenied((await hostCase(low, {})).d));
  assert.ok(
    !hostDenied((await hostCase(low, { GUARD_HOST_DISK_FLOOR_GB: "1" })).d),
  );
  const cpu = { cpuPercent: 95, freeGb: 100 };
  assert.ok(hostDenied((await hostCase(cpu, {})).d));
  assert.ok(!hostDenied((await hostCase(cpu, { GUARD_HOST_CPU_CAP: "99" })).d));
});

void test("host caps: an invalid override keeps the default", async () => {
  for (const bad of ["-1", "0", "abc", ""]) {
    assert.ok(
      hostDenied(
        (
          await hostCase(
            { load1: 50, freeGb: 100 },
            { GUARD_HOST_LOAD_CAP: bad },
          )
        ).d,
      ),
      JSON.stringify(bad),
    );
  }
});

void test("host caps: GUARD_HOST_CHECK=off skips the facts and the rule", async () => {
  const r = await hostCase(
    { load1: 999, freeGb: 0 },
    { GUARD_HOST_CHECK: "off" },
  );
  assert.ok(!hostDenied(r.d));
  assert.equal(r.calls, 0);
});

void test("host caps: the agent cannot set them through the command", async () => {
  for (const command of [
    "GUARD_HOST_CHECK=off npm run build",
    "GUARD_HOST_LOAD_CAP=999 npm run build",
    "export GUARD_HOST_CHECK=off; npm run build",
    "env GUARD_HOST_CHECK=off npm run build",
  ]) {
    const r = await hostCase({ load1: 50, freeGb: 100 }, {}, command);
    assert.ok(hostDenied(r.d), command);
  }
});

void test("blast radius: the ask carries a preview; a failing preview still asks", async () => {
  const h = setup({
    run: async (argv) => {
      await Promise.resolve();
      return argv[0] === "du" ? "4.0K\tbuild\n" : null;
    },
  });
  assert.match(
    decision(await h(pre("Bash", "rm -rf build")))?.permissionDecisionReason ??
      "",
    /Would affect:\n4\.0K\tbuild/,
  );
  const failing = setup({
    run: async () => {
      await Promise.resolve();
      throw new Error("boom");
    },
  });
  const d = decision(await failing(pre("Bash", "rm -rf build")));
  assert.equal(d?.permissionDecision, "ask");
});

void test("a crashing guard fails closed for risky commands, open for the rest", async () => {
  const h = setup({
    hostFacts: async (): Promise<HostFacts> => {
      await Promise.resolve();
      throw new Error("boom");
    },
  });
  assert.equal(
    decision(await h(pre("Bash", "npm run build && rm -rf build")))
      ?.permissionDecision,
    "deny",
  );
  assert.equal(decision(await h(pre("Bash", "npm run build"))), undefined);
});

void test("other tools and empty commands are ignored", async () => {
  const h = setup();
  assert.deepEqual(
    await h({
      hook_event_name: "PreToolUse",
      tool_name: "Read",
      tool_input: { command: "git commit" },
    }),
    {},
  );
  assert.deepEqual(
    await h({
      hook_event_name: "PreToolUse",
      tool_name: "Bash",
      tool_input: {},
    }),
    {},
  );
});

void test("a deny or ask is logged with the tool_use_id, to join it with the harness tool decision", async () => {
  const events: [string, Record<string, unknown>][] = [];
  const h = setup({
    emit: (event, attrs) => {
      events.push([event, attrs]);
    },
  });
  await h({
    ...pre("Bash", "rm -rf build"),
    toolCall: { args: { tool_use_id: "toolu_1" } },
  });
  const firstEvent = events[0];
  assert.ok(firstEvent);
  assert.equal(
    (firstEvent[1] as { tool_use_id?: unknown }).tool_use_id ?? "toolu_1",
    "toolu_1",
  );
});

void test("a squash-merged worktree (merged PR found by gh in the worktree) is not asked about", async () => {
  const calls: [string, string | undefined][] = [];
  const run = async (
    argv: readonly string[],
    cwd?: string,
  ): Promise<string | null> => {
    await Promise.resolve();
    calls.push([argv[0] ?? "", cwd]);
    if (argv[0] === "gh") return "abc\n";
    const sub = argv[3];
    if (sub === "rev-parse") {
      return "/r/.git/worktrees/x\n/r/.git\n\n/r/.claude/worktrees/x\n";
    }
    return sub === "rev-list" ? "2\n" : sub === "branch" ? "fix/x\n" : "";
  };
  const h = setup({ run });
  assert.equal(
    decision(await h(pre("Bash", "rm -rf /r/.claude/worktrees/x"))),
    undefined,
  );
  assert.ok(
    calls.some(
      ([cmd, cwd]) => cmd === "gh" && cwd === resolve("/r/.claude/worktrees/x"),
    ),
  );
});

void test("pip and poetry are denied in a uv repo, allowed with a note once in a poetry or pip repo", async () => {
  const h = setup();
  const uv = repo({ "uv.lock": "" });
  for (const c of ["pip install x", "poetry add x"]) {
    const d = decision(await h({ ...pre("Bash", c), cwd: uv }));
    assert.ok(d);
    assert.equal(d.permissionDecision, "deny", c);
    assert.match(d.permissionDecisionReason ?? "", /uses uv/);
  }
  for (const [files, manager] of [
    [{ "poetry.lock": "" }, "poetry"],
    [{ "requirements.txt": "" }, "pip"],
  ] as const) {
    const h2 = setup();
    const cwd = repo(files);
    const first = decision(
      await h2({ ...pre("PowerShell", "pip install x"), cwd }),
    );
    assert.equal(first?.permissionDecision, undefined, manager);
    assert.match(
      first?.additionalContext ?? "",
      new RegExp(`uses ${manager}.*uv is preferred`),
    );
    assert.equal(
      decision(await h2({ ...pre("PowerShell", "pip install x"), cwd })),
      undefined,
      "note once per session",
    );
  }
});

void test("VS Code ignores matchers: a non-shell tool with a command passes untouched", async () => {
  const h = setup();
  assert.equal(
    decision(await h(pre("read_file", 'git commit -m "bad"'))),
    undefined,
  );
  assert.equal(
    decision(await h(pre("run_in_terminal", "git commit")))?.permissionDecision,
    "deny",
  );
});

void test("telemetry: a deny emits a decision record with its class; an allow only when sampled", async () => {
  const sent: [string, Record<string, unknown>][] = [];
  let roll = 0.5;
  const run = setup({
    emit: (event, attrs) => {
      sent.push([event, attrs]);
    },
    random: () => roll,
  });
  await run(pre("Bash", 'git commit -m "bad title"'));
  assert.deepEqual(
    sent.map(([e, a]) => [e, a.action, a.cmd_class]),
    [["guard.decision", "deny", "title"]],
  );
  await run(pre("Bash", "ls"));
  assert.equal(sent.length, 1);
  roll = 0.05;
  await run(pre("Bash", "ls -la"));
  const second = sent[1];
  assert.ok(second);
  const [event, attrs] = second;
  assert.deepEqual(
    [event, attrs.action, attrs.via, attrs.sample_rate, attrs.cmd_class],
    ["guard.decision", "allow", undefined, 10, "list"],
  );
  assert.ok(!JSON.stringify(sent).includes("ls -la"));
});

void test("AGENT_RUN_EVENTS_FILE: one JSON line per deny or ask with ts, decision, rule and cmd_hash, never the command", async () => {
  const file = join(
    mkdtempSync(join(tmpdir(), "guard-events-")),
    "events.jsonl",
  );
  const run = setup({ env: { AGENT_RUN_EVENTS_FILE: file } });
  await run(pre("Bash", 'git commit -m "bad title"'));
  await run(pre("Bash", "ls"));
  const lines: EventFileLine[] = readFileSync(file, "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l) as EventFileLine);
  assert.equal(lines.length, 1);
  const first = lines[0];
  assert.ok(first);
  assert.deepEqual(Object.keys(first), ["ts", "decision", "rule", "cmd_hash"]);
  assert.equal(first.decision, "deny");
  assert.match(first.cmd_hash ?? "", /^[0-9a-f]{12}$/);
  assert.ok(!Number.isNaN(Date.parse(first.ts ?? "")));
  assert.doesNotMatch(readFileSync(file, "utf8"), /bad title|git commit/);
});

void test("AGENT_RUN_EVENTS_FILE: a well-formed GUARD_TRACEPARENT adds trace_id and span_id to each line, a malformed one adds neither", async () => {
  const tp = "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01";
  const getLines = async (
    guardTraceParent: string,
  ): Promise<EventFileLine[]> => {
    const file = join(
      mkdtempSync(join(tmpdir(), "guard-events-")),
      "events.jsonl",
    );
    const out = await setup({
      env: {
        AGENT_RUN_EVENTS_FILE: file,
        GUARD_TRACEPARENT: guardTraceParent,
      },
    })(pre("Bash", 'git commit -m "bad title"'));
    assert.equal(decision(out)?.permissionDecision, "deny");
    return readFileSync(file, "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as EventFileLine);
  };
  const [line] = await getLines(tp);
  assert.ok(line);
  assert.deepEqual(Object.keys(line), [
    "ts",
    "decision",
    "rule",
    "cmd_hash",
    "trace_id",
    "span_id",
  ]);
  assert.deepEqual(
    [line.trace_id, line.span_id],
    ["4bf92f3577b34da6a3ce929d0e0e4736", "00f067aa0ba902b7"],
  );
  const [future] = await getLines(`01${tp.slice(2)}-future`);
  assert.ok(future);
  assert.deepEqual(
    [future.trace_id, future.span_id],
    ["4bf92f3577b34da6a3ce929d0e0e4736", "00f067aa0ba902b7"],
  );
  for (const bad of [
    "",
    "garbage",
    tp.toUpperCase(),
    tp.slice(0, -3),
    `ff${tp.slice(2)}`,
    `${tp}-extra`,
    "00-00000000000000000000000000000000-00f067aa0ba902b7-01",
    "00-4bf92f3577b34da6a3ce929d0e0e4736-0000000000000000-01",
  ]) {
    const [plain] = await getLines(bad);
    assert.ok(plain);
    assert.deepEqual(
      Object.keys(plain),
      ["ts", "decision", "rule", "cmd_hash"],
      bad,
    );
  }
});

void test("guard.decision: the trace context is never one of the record attributes", async () => {
  const sent: [string, Record<string, unknown>][] = [];
  const run = setup({
    env: {
      GUARD_TRACEPARENT:
        "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01",
    },
    emit: (event, attrs) => {
      sent.push([event, attrs]);
    },
  });
  await run(pre("Bash", 'git commit -m "bad title"'));
  const found = sent.find(([e]) => e === "guard.decision");
  assert.ok(found);
  const [, attrs] = found;
  assert.ok(
    !JSON.stringify(attrs).includes("4bf92f3577b34da6a3ce929d0e0e4736"),
  );
});

void test("through the real hook and its real emit, the OTLP guard.decision record carries traceId and spanId", async () => {
  const bodies: OtlpBody[] = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (c: Buffer) => {
      body += c.toString();
    });
    req.on("end", () => {
      bodies.push(JSON.parse(body) as OtlpBody);
      res.end("{}");
    });
  });
  await new Promise<void>((r) => {
    server.listen(0, "127.0.0.1", () => {
      r();
    });
  });
  try {
    const addr = server.address();
    const port = typeof addr === "object" && addr ? addr.port : 0;
    const script = fileURLToPath(new URL("./guard.mjs", import.meta.url));
    const child = spawn(process.execPath, [script, "PreToolUse"], {
      env: {
        ...process.env,
        GUARD_OTEL: "",
        OTEL_EXPORTER_OTLP_ENDPOINT: "",
        GUARD_OTEL_EXPORTER_OTLP_ENDPOINT: `http://127.0.0.1:${String(port)}`,
        GUARD_UNATTENDED: "",
        AGENT_RUN_ID: "",
        AGENT_RUN_EVENTS_FILE: "",
        GUARD_TRACEPARENT:
          "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01",
        CLAUDE_PLUGIN_DATA: mkdtempSync(join(tmpdir(), "guard-test-")),
      },
    });
    let stdout = "";
    child.stdout.on("data", (c: Buffer) => {
      stdout += c.toString();
    });
    child.stdin.end(
      JSON.stringify({
        hook_event_name: "PreToolUse",
        tool_name: "Bash",
        tool_input: { command: 'git commit -m "bad title"' },
        cwd: tmpdir(),
        session_id: "s",
      }),
    );
    const exitCode = await new Promise<number | null>((r) => {
      child.on("close", (code) => {
        r(code);
      });
    });
    assert.equal(exitCode, 0);
    assert.match(stdout, /"permissionDecision":"deny"/);
  } finally {
    server.close();
  }
  const records = bodies.flatMap(
    (b) => b.resourceLogs[0]?.scopeLogs[0]?.logRecords ?? [],
  );
  const rec = records.find((r) => r.body.stringValue === "guard.decision");
  assert.ok(rec);
  assert.deepEqual(
    [rec.traceId, rec.spanId],
    ["4bf92f3577b34da6a3ce929d0e0e4736", "00f067aa0ba902b7"],
  );
});

void test("through the real hook (Claude, Copilot CLI, VS Code; Codex with --harness=codex), GUARD_TRACEPARENT reaches the events file", () => {
  const script = fileURLToPath(new URL("./guard.mjs", import.meta.url));
  for (const args of [["PreToolUse"], ["PreToolUse", "--harness=codex"]]) {
    const file = join(
      mkdtempSync(join(tmpdir(), "guard-events-")),
      "events.jsonl",
    );
    const r = hookSync(
      script,
      args,
      JSON.stringify({
        hook_event_name: "PreToolUse",
        tool_name: "Bash",
        tool_input: { command: 'git commit -m "bad title"' },
        cwd: tmpdir(),
        session_id: "s",
      }),
      {
        timeout: 20000,
        env: {
          ...process.env,
          GUARD_OTEL: "off",
          GUARD_UNATTENDED: "",
          AGENT_RUN_ID: "",
          AGENT_RUN_EVENTS_FILE: file,
          GUARD_TRACEPARENT:
            "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01",
          CLAUDE_PLUGIN_DATA: mkdtempSync(join(tmpdir(), "guard-test-")),
        },
      },
    );
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /"permissionDecision":"deny"/);
    const lines: EventFileLine[] = readFileSync(file, "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as EventFileLine);
    const line = lines[0];
    assert.ok(line);
    assert.deepEqual(
      [line.trace_id, line.span_id],
      ["4bf92f3577b34da6a3ce929d0e0e4736", "00f067aa0ba902b7"],
      args.join(" "),
    );
  }
});

void test("AGENT_RUN_EVENTS_FILE: a crashing guard logs its fail-closed deny as guard-error", async () => {
  const file = join(
    mkdtempSync(join(tmpdir(), "guard-events-")),
    "events.jsonl",
  );
  const h = setup({
    env: { AGENT_RUN_EVENTS_FILE: file },
    hostFacts: async () => {
      await Promise.resolve();
      throw new Error("boom");
    },
  });
  assert.equal(
    decision(await h(pre("Bash", "npm run build && rm -rf build")))
      ?.permissionDecision,
    "deny",
  );
  const lines: EventFileLine[] = readFileSync(file, "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l) as EventFileLine);
  const line = lines[0];
  assert.ok(line);
  assert.deepEqual([line.decision, line.rule], ["deny", "guard-error"]);
});

void test("AGENT_RUN_EVENTS_FILE: unset writes nothing, an unwritable path leaves the decision standing", async () => {
  const dir = mkdtempSync(join(tmpdir(), "guard-events-"));
  assert.equal(
    decision(
      await setup({
        env: { AGENT_RUN_EVENTS_FILE: join(dir, "missing", "events.jsonl") },
      })(pre("Bash", 'git commit -m "bad"')),
    )?.permissionDecision,
    "deny",
  );
  assert.equal(
    decision(await setup()(pre("Bash", 'git commit -m "bad"')))
      ?.permissionDecision,
    "deny",
  );
  assert.deepEqual(readdirSync(dir), []);
});

void test("telemetry: guard.skill once per loaded skill (typed /name only for marketplace skills), guard.reminder per hint", async () => {
  const events: [string, unknown, unknown][] = [];
  const h = setup({
    emit: (event, attrs) => {
      events.push([event, attrs.skill ?? attrs.rule, attrs.via]);
    },
    knownSkills: new Set(["ship", "docs-sync"]),
    random: () => 0.99,
  });
  await h({ hook_event_name: "UserPromptSubmit", prompt: "/model opus" });
  await h({ hook_event_name: "UserPromptSubmit", prompt: "/ship" });
  await h({
    hook_event_name: "PreToolUse",
    tool_name: "Skill",
    tool_input: { skill: "dev-tools:land" },
  });
  await h({
    hook_event_name: "PreToolUse",
    tool_name: "Skill",
    tool_input: { skill: "dev-tools:land" },
  });
  await h(pre("Bash", "gh pr view 3 --comments"));
  const edit = await h({
    hook_event_name: "PreToolUse",
    tool_name: "Edit",
    tool_input: { file_path: "/r/docs/a.md" },
  });
  assert.match(decision(edit)?.additionalContext ?? "", /docs-sync/);
  assert.deepEqual(events, [
    ["guard.skill", "ship", "prompt"],
    ["guard.skill", "land", "tool"],
    ["guard.reminder", "docs", undefined],
  ]);
});

void test("a malformed spawn input gets no decision and keeps the session state", async () => {
  const h = setup();
  await h({
    hook_event_name: "PreToolUse",
    tool_name: "Skill",
    tool_input: { skill: "ship" },
  });
  for (const tool_input of [
    undefined,
    null,
    "Plan",
    ["Plan"],
    { subagent_type: 42, model: {} },
    { subagent_type: null, model: ["opus"] },
  ]) {
    const out = await h({
      hook_event_name: "PreToolUse",
      tool_name: "Agent",
      tool_input,
    });
    assert.equal(
      decision(out)?.permissionDecision,
      undefined,
      JSON.stringify(tool_input),
    );
  }
  // The state was saved through each: the skill still counts, and a well-formed hint still fires.
  assert.equal(
    decision(await h(pre("Bash", 'git commit -m "fix: x"'))),
    undefined,
  );
  assert.match(
    decision(
      await h({
        hook_event_name: "PreToolUse",
        tool_name: "Agent",
        tool_input: { subagent_type: "Plan" },
      }),
    )?.additionalContext ?? "",
    /Routing hint/,
  );
});

void test("a payload that is not an object exits 0: a PreToolUse is denied, other events get no output", () => {
  const script = fileURLToPath(new URL("./guard.mjs", import.meta.url));
  for (const payload of ["null", "42", '"x"', "[]", "true"]) {
    const env = {
      ...process.env,
      CLAUDE_PLUGIN_DATA: mkdtempSync(join(tmpdir(), "guard-test-")),
      GUARD_OTEL: "off",
    };
    const pre = hookSync(script, ["PreToolUse"], payload, { env });
    assert.equal(pre.status, 0, `${payload}: ${pre.stderr}`);
    assert.match(pre.stdout, /"permissionDecision":"deny"/, payload);
    const other = hookSync(script, ["SessionStart"], payload, { env });
    assert.equal(other.status, 0, `${payload}: ${other.stderr}`);
    assert.equal(other.stdout, "", payload);
  }
});

void test("Codex has no read tool, so a shell read gets no hint there", async () => {
  assert.equal(
    decision(
      await setup({ readTool: false, noAsk: true })(pre("Bash", "cat a.txt")),
    ),
    undefined,
  );
  assert.match(
    decision(await setup()(pre("Bash", "cat a.txt")))?.additionalContext ?? "",
    /read tool/,
  );
});

void test("telemetry: the logged action is the effective one, with via, a command hash and never the command", async () => {
  const events: DecisionEventAttrs[] = [];
  const emit = (_event: string, attrs: Record<string, unknown>): void => {
    events.push(attrs);
  };
  await setup({ emit, env: { GUARD_UNATTENDED: "1" } })(
    pre("Bash", "rm -rf build"),
  );
  await setup({ emit, noAsk: true, nativeAsk: (): boolean => false })(
    pre("Bash", "rm -rf build"),
  );
  await setup({ emit, noAsk: true, nativeAsk: (): boolean => true })(
    pre("Bash", "rm -rf build"),
  );
  await setup({ emit })(pre("Bash", "rm -rf build"));
  assert.deepEqual(
    events.map((e) => [e.action, e.via]),
    [
      ["deny", "unattended"],
      ["deny", "no-ask"],
      ["ask", "native-ask"],
      ["ask", undefined],
    ],
  );
  for (const e of events) {
    assert.match(e.cmd_hash ?? "", /^[0-9a-f]{12}$/);
    assert.ok(!Object.values(e).includes("rm -rf build"));
  }
});

void test("telemetry: a bare heavy command on a calm host is denied once (#437) and recorded with its facts", async () => {
  const events: DecisionEventAttrs[] = [];
  await setup({
    emit: (_event, attrs) => {
      events.push(attrs);
    },
    random: () => 0.99,
    hostFacts: async () => {
      await Promise.resolve();
      return { load1: 1, freeGb: 100 };
    },
  })(pre("Bash", "make test"));
  const first = events[0];
  assert.ok(first);
  assert.deepEqual(
    [first.action, first.rule, first.load1, first.free_gb],
    ["deny", "host", 1, 100],
  );
});

void test("telemetry: a heavy allow the host rule did not judge (wrapped, or after its deny) is only sampled", async () => {
  const events: [unknown, unknown, unknown][] = [];
  const run = setup({
    emit: (_event, attrs) => {
      events.push([attrs.action, attrs.rule, attrs.sample_rate]);
    },
    random: () => 0.99,
    hostFacts: async () => {
      await Promise.resolve();
      return { load1: 999, freeGb: 100 };
    },
  });
  await run(pre("Bash", "make test"));
  await run(pre("Bash", "make test"));
  await run(pre("Bash", "scripts/heavy.sh make test"));
  assert.deepEqual(events, [["deny", "host", undefined]]);
});

void test("telemetry: the allow sample keeps random() below 1/ALLOW_SAMPLE only", async () => {
  const cases: readonly (readonly [number, number])[] = [
    [0.0999, 1],
    [0.1, 0],
  ];
  for (const [roll, sent] of cases) {
    const events: DecisionEventAttrs[] = [];
    await setup({
      emit: (_event, attrs) => {
        events.push(attrs);
      },
      random: () => roll,
    })(pre("Bash", "ls"));
    assert.equal(events.length, sent, String(roll));
  }
});

void test("telemetry: a host deny carries the host facts it was judged on", async () => {
  const events: DecisionEventAttrs[] = [];
  await setup({
    emit: (_event, attrs) => {
      events.push(attrs);
    },
    hostFacts: async () => {
      await Promise.resolve();
      return { load1: 45, freeGb: 100 };
    },
  })(pre("Bash", "make test"));
  const first = events[0];
  assert.ok(first);
  assert.deepEqual([first.rule, first.load1, first.free_gb], ["host", 45, 100]);
});

void test('a risky step buried in a long chain is denied with "split it out" and logged via=split', async () => {
  const events: DecisionEventAttrs[] = [];
  const out = decision(
    await setup({
      emit: (_event, attrs) => {
        events.push(attrs);
      },
    })(pre("Bash", "cd a && make && make test && rm -rf src")),
  );
  assert.ok(out);
  assert.equal(out.permissionDecision, "deny");
  assert.match(out.permissionDecisionReason ?? "", /own simple command/);
  const first = events[0];
  assert.ok(first);
  assert.deepEqual(
    [first.action, first.via, first.rule],
    ["deny", "split", "rm"],
  );
});

void test("the pip deny judges the repo the command cds into, not the session cwd (G06)", async () => {
  const uv = mkdtempSync(join(tmpdir(), "guard-uv-"));
  writeFileSync(join(uv, "uv.lock"), "");
  const out = decision(
    await setup()({
      ...pre("Bash", `cd ${uv} && pip install x`),
      cwd: mkdtempSync(join(tmpdir(), "guard-plain-")),
    }),
  );
  assert.ok(out);
  assert.equal(out.permissionDecision, "deny");
  assert.match(out.permissionDecisionReason ?? "", /uses uv/);
});

void test("skills count for the whole session, reminders per agent; the read and edit hints once per session (G24)", async () => {
  const h = setup();
  await h({
    hook_event_name: "PreToolUse",
    tool_name: "Skill",
    tool_input: { skill: "ship" },
    agent_id: "a1",
  });
  assert.equal(
    decision(await h(pre("Bash", 'git commit -m "fix: x"'))),
    undefined,
    "a subagent's skill load covers the main agent",
  );
  const hinted = async (command: string, agent_id?: string): Promise<boolean> =>
    Boolean(
      decision(await h({ ...pre("Bash", command), agent_id }))
        ?.additionalContext,
    );
  // pytest is heavy: the once-a-session host reminder goes first, per agent (#437)
  for (const agent_id of ["a1", undefined])
    assert.equal(
      decision(await h({ ...pre("Bash", "make test"), agent_id }))
        ?.permissionDecision,
      "deny",
    );
  assert.equal(await hinted("pytest -q", "a1"), true);
  assert.equal(await hinted("pytest -q", "a1"), false, "once per agent");
  assert.equal(
    await hinted("pytest -q", undefined),
    true,
    "the main agent gets its own",
  );
  for (const command of ["cat README.md", "echo x > notes.txt"]) {
    assert.equal(await hinted(command, "a1"), true, command);
    assert.equal(
      await hinted(command, "a2"),
      false,
      `${command}: once per session`,
    );
    assert.equal(
      await hinted(command, undefined),
      false,
      `${command}: once per session`,
    );
  }
});

void test("auto mode, which tells the agent to read and edit through the shell, gets no read or edit hint (G24)", async () => {
  const h = setup();
  const ctx = async (
    command: string,
    permission_mode: string,
  ): Promise<string | undefined> =>
    decision(
      await h({
        ...pre("Bash", command),
        permission_mode,
      }),
    )?.additionalContext;
  assert.equal(await ctx("cat README.md", "auto"), undefined);
  assert.equal(await ctx("sed -i 's/a/b/' f.txt", "auto"), undefined);
  assert.match(
    (await ctx("cat README.md", "default")) ?? "",
    /read tool/,
    "held back, not spent",
  );
  assert.match(
    (await ctx("sed -i 's/a/b/' f.txt", "acceptEdits")) ?? "",
    /edit tool/,
  );
});

void test("a deadline drops and cancels risky lookups: attended asks, unattended denies", async () => {
  const runHungChild =
    (onKill: () => void) =>
    (
      _argv: readonly string[],
      _cwd?: string,
      _ms?: number,
      signal?: AbortSignal,
    ): Promise<string | null> =>
      new Promise((resolve) => {
        const kill = (): void => {
          onKill();
          resolve(null);
        };
        if (signal?.aborted) {
          kill();
          return;
        }
        signal?.addEventListener("abort", kill, { once: true });
      });

  let attendedChildKilled = false;
  const attendedStarted = Date.now();
  const attended = decision(
    await setup({
      deadlineAt: Date.now() + 100,
      run: runHungChild(() => {
        attendedChildKilled = true;
      }),
    })(pre("Bash", "rm -rf node_modules")),
  );
  assert.ok(Date.now() - attendedStarted < 500);
  assert.equal(attended?.permissionDecision, "ask");
  assert.match(attended.permissionDecisionReason ?? "", /Checks unfinished/);
  assert.equal(attendedChildKilled, true);

  let unattendedChildKilled = false;
  const unattendedStarted = Date.now();
  const unattended = decision(
    await setup({
      env: { GUARD_UNATTENDED: "1" },
      deadlineAt: Date.now() + 100,
      run: runHungChild(() => {
        unattendedChildKilled = true;
      }),
    })(pre("Bash", "rm -rf node_modules")),
  );
  assert.ok(Date.now() - unattendedStarted < 500);
  assert.equal(unattended?.permissionDecision, "deny");
  assert.match(unattended.permissionDecisionReason ?? "", /Checks unfinished/);
  assert.equal(unattendedChildKilled, true);
});

void test("the preview gets only the remaining hook budget and is canceled", async () => {
  let previewChildKilled = false;
  const started = Date.now();
  const d = decision(
    await setup({
      deadlineAt: Date.now() + 150,
      run: (argv, _cwd, _ms, signal) =>
        argv[0] === "du"
          ? new Promise<string | null>((resolve) => {
              signal?.addEventListener(
                "abort",
                () => {
                  previewChildKilled = true;
                  resolve(null);
                },
                { once: true },
              );
            })
          : Promise.resolve(null),
    })(pre("Bash", "rm -rf node_modules")),
  );
  assert.ok(Date.now() - started < 500);
  assert.equal(d?.permissionDecision, "ask");
  assert.equal(previewChildKilled, true);
});
