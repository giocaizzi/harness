import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { registerToolOnce } from "./tool-registration.mjs";
import { loadAgents, parseAgentFrontmatter } from "./agents.mjs";
import { childEnv, piArgs } from "./child.mjs";
import { MAX_DEPTH } from "./constants.mjs";
import subagentExtension from "./subagent.mjs";
import type {
  AskQuestionToolDefinition,
  AgentDefinition,
  ChildIds,
  PiHost,
  PiToolDefinition,
  SubagentUpdate,
} from "./types.mjs";

type RecordedEvent =
  { kind: "update"; update: SubagentUpdate } | { kind: "run"; argv: string[] };

const inheritedParentSession = process.env.GUARD_PARENT_SESSION;
const inheritedAgentId = process.env.GUARD_AGENT_ID;
const shutdownHandlers = new Set<() => void>();

interface ToolRegistrationModule {
  registerToolOnce: typeof registerToolOnce;
}

function isToolRegistrationModule(
  value: unknown,
): value is ToolRegistrationModule {
  return (
    typeof value === "object" &&
    value !== null &&
    "registerToolOnce" in value &&
    typeof value.registerToolOnce === "function"
  );
}

function fireSessionShutdown(): void {
  for (const handler of shutdownHandlers) {
    handler();
  }
  shutdownHandlers.clear();
}

beforeEach(() => {
  delete process.env.GUARD_PARENT_SESSION;
  delete process.env.GUARD_AGENT_ID;
});

afterEach(() => {
  fireSessionShutdown();
  if (inheritedParentSession === undefined)
    delete process.env.GUARD_PARENT_SESSION;
  else process.env.GUARD_PARENT_SESSION = inheritedParentSession;
  if (inheritedAgentId === undefined) delete process.env.GUARD_AGENT_ID;
  else process.env.GUARD_AGENT_ID = inheritedAgentId;
});

const captureTool = (
  deps: Parameters<typeof subagentExtension>[1],
): PiToolDefinition => {
  fireSessionShutdown();
  let registered: PiToolDefinition | undefined;
  subagentExtension(
    {
      registerTool: (t) => {
        if (t.name === "subagent") {
          registered = t as PiToolDefinition;
        }
      },
      on: (_event, handler) => {
        shutdownHandlers.add(handler);
      },
    },
    deps,
  );
  assert.ok(registered);
  return registered;
};

void test("parseAgentFrontmatter: extracts metadata and prompt body", () => {
  const content = `---
name: custom-agent
description: Custom agent description
tools: read, grep
effort: low
---
You are a custom agent.`;
  const parsed = parseAgentFrontmatter(content, "default-name");
  assert.deepEqual(parsed, {
    name: "custom-agent",
    description: "Custom agent description",
    tools: ["read", "grep"],
    thinking: "low",
    prompt: "You are a custom agent.",
  });

  const noNameContent = `---
description: No name agent
---
Prompt here.`;
  const fallback = parseAgentFrontmatter(noNameContent, "fallback-agent");
  assert.ok(fallback);
  assert.equal(fallback.name, "fallback-agent");
  assert.equal(fallback.description, "No name agent");
  assert.equal(fallback.tools, null);
  assert.equal(fallback.prompt, "Prompt here.");

  assert.equal(parseAgentFrontmatter("invalid content"), null);
});

void test("loadAgents: every plugin agent, with Claude tools mapped to pi tools", () => {
  const agents = Object.fromEntries(loadAgents().map((a) => [a.name, a]));
  for (const name of ["scout", "escalate", "api-reviewer"]) {
    assert.ok(agents[name], name);
  }
  assert.deepEqual(agents.scout?.tools, ["read", "grep", "find", "ls", "bash"]);
  assert.equal(agents.escalate?.tools, null);
  assert.equal(agents.scout.thinking, "low");
  assert.match(agents.scout.prompt, /read-only scout/);
});

void test("piArgs: session model, narrowed tools, the prompt file and the task", () => {
  assert.deepEqual(piArgs({ tools: ["read"] }, "look", "/p.md", "prov/m"), [
    "-p",
    "--no-session",
    "--model",
    "prov/m",
    "--tools",
    "read",
    "--append-system-prompt",
    "/p.md",
    "Task: look",
  ]);
  assert.deepEqual(piArgs({ tools: null }, "go", "/p.md"), [
    "-p",
    "--no-session",
    "--append-system-prompt",
    "/p.md",
    "Task: go",
  ]);
  assert.deepEqual(piArgs({ tools: null, thinking: "medium" }, "go", "/p.md"), [
    "-p",
    "--no-session",
    "--thinking",
    "medium",
    "--append-system-prompt",
    "/p.md",
    "Task: go",
  ]);
});

void test("the model and thinking level reach onUpdate before the child starts, for hud (#219)", async () => {
  const events: RecordedEvent[] = [];
  const agents: AgentDefinition[] = [
    {
      name: "scout",
      description: "d",
      tools: null,
      thinking: "low",
      prompt: "p",
    },
    { name: "plain", description: "d", tools: null, prompt: "p" },
  ];
  const tool = captureTool({
    loadAgents: () => agents,
    run: (argv) => {
      events.push({ kind: "run", argv });
      return Promise.resolve({ code: 0, out: "ok", err: "" });
    },
  });
  const onUpdate = (update: SubagentUpdate): void => {
    events.push({ kind: "update", update });
  };
  await tool.execute("t1", { agent: "scout", task: "x" }, undefined, onUpdate, {
    cwd: "/",
    model: { provider: "p", id: "m" },
  });
  assert.deepEqual(events[0], {
    kind: "update",
    update: { content: [], details: { model: "p/m", thinking: "low" } },
  });
  const firstRun = events[1];
  assert.equal(firstRun?.kind, "run");
  assert.ok(firstRun.argv.join(" ").includes("--model p/m --thinking low"));
  events.length = 0;
  await tool.execute("t2", { agent: "plain", task: "x" }, undefined, onUpdate, {
    cwd: "/",
    model: { provider: "p", id: "m" },
  });
  assert.deepEqual(events[0], {
    kind: "update",
    update: { content: [], details: { model: "p/m" } },
  });
  const secondRun = events[1];
  assert.equal(secondRun?.kind, "run");
  assert.ok(!secondRun.argv.includes("--thinking"));
});

void test("the tool runs the agent and returns its answer, or throws on failure", async () => {
  const agents: AgentDefinition[] = [
    { name: "scout", description: "d", tools: ["read"], prompt: "p" },
  ];
  const tool = captureTool({
    loadAgents: () => agents,
    run: (argv) =>
      Promise.resolve({
        code: 0,
        out: `ran ${argv.at(-1) ?? ""}\n`,
        err: "",
      }),
  });
  assert.match(tool.description, /- scout: d/);
  const r = await tool.execute(
    "id",
    { agent: "scout", task: "x" },
    undefined,
    undefined,
    { cwd: "/", model: { provider: "p", id: "m" } },
  );
  assert.equal(r.content[0]?.text, "ran Task: x");
  await assert.rejects(
    tool.execute("id", { agent: "nope", task: "x" }, undefined, undefined, {}),
    /Unknown agent/,
  );
  const failingTool = captureTool({
    loadAgents: () => agents,
    run: () => Promise.resolve({ code: 2, out: "", err: "boom" }),
  });
  await assert.rejects(
    failingTool.execute(
      "id",
      { agent: "scout", task: "x" },
      undefined,
      undefined,
      {},
    ),
    /exit 2.*boom/,
  );
});

void test("a subagent's pi runs without the guard's stop check and result gate: the parent's stop runs them", () => {
  assert.deepEqual(childEnv({ PATH: "/bin" }), {
    PATH: "/bin",
    GUARD_STOP_CHECK: "off",
    GUARD_RESULT_GATE: "off",
    PI_SUBAGENT_DEPTH: "1",
  });
});

void test("the child names the parent session and itself, so the guard keeps its reminders apart and shares its skills (#172)", async () => {
  assert.deepEqual(childEnv({}, { session: "s1", agent: "scout-t1" }), {
    GUARD_STOP_CHECK: "off",
    GUARD_RESULT_GATE: "off",
    PI_SUBAGENT_DEPTH: "1",
    GUARD_PARENT_SESSION: "s1",
    GUARD_AGENT_ID: "scout-t1",
  });
  let ids: ChildIds | undefined;
  const tool = captureTool({
    loadAgents: () => [
      { name: "scout", description: "d", tools: null, prompt: "p" },
    ],
    run: (_argv, _cwd, _signal, i) => {
      ids = i;
      return Promise.resolve({ code: 0, out: "ok", err: "" });
    },
  });
  await tool.execute(
    "t1",
    { agent: "scout", task: "x" },
    undefined,
    undefined,
    { cwd: "/", sessionManager: { getSessionId: () => "s1" } },
  );
  assert.deepEqual(ids, { session: "s1", agent: "scout-t1" });
});

void test("nesting is counted in the child and refused past MAX_DEPTH, so a driver can fan out but a loop cannot", async () => {
  assert.equal(childEnv({ PI_SUBAGENT_DEPTH: "1" }).PI_SUBAGENT_DEPTH, "2");
  const agents: AgentDefinition[] = [
    { name: "worker", description: "d", tools: ["read"], prompt: "p" },
  ];
  const tool = captureTool({
    loadAgents: () => agents,
    run: () => Promise.resolve({ code: 0, out: "ok", err: "" }),
  });
  const saved = process.env.PI_SUBAGENT_DEPTH;
  try {
    process.env.PI_SUBAGENT_DEPTH = String(MAX_DEPTH - 1);
    const res = await tool.execute(
      "id",
      { agent: "worker", task: "x" },
      undefined,
      undefined,
      {},
    );
    assert.equal(res.content[0]?.text, "ok");
    process.env.PI_SUBAGENT_DEPTH = String(MAX_DEPTH);
    await assert.rejects(
      tool.execute(
        "id",
        { agent: "worker", task: "x" },
        undefined,
        undefined,
        {},
      ),
      /nest at most 3 deep; return the split/,
    );
  } finally {
    if (saved === undefined) delete process.env.PI_SUBAGENT_DEPTH;
    else process.env.PI_SUBAGENT_DEPTH = saved;
  }
});

void test("a subagent cannot spawn another driver or escalate (#recursion)", async () => {
  const agents: AgentDefinition[] = [
    { name: "driver", description: "d", tools: null, prompt: "p" },
    { name: "escalate", description: "e", tools: null, prompt: "p" },
  ];
  const tool = captureTool({
    loadAgents: () => agents,
    run: () => Promise.resolve({ code: 0, out: "ok", err: "" }),
  });
  const saved = process.env.PI_SUBAGENT_DEPTH;
  try {
    process.env.PI_SUBAGENT_DEPTH = "1";
    await assert.rejects(
      tool.execute(
        "id",
        { agent: "driver", task: "x" },
        undefined,
        undefined,
        {},
      ),
      /A subagent cannot spawn another driver/,
    );
    await assert.rejects(
      tool.execute(
        "id",
        { agent: "escalate", task: "x" },
        undefined,
        undefined,
        {},
      ),
      /A subagent cannot spawn another escalate/,
    );
  } finally {
    if (saved === undefined) delete process.env.PI_SUBAGENT_DEPTH;
    else process.env.PI_SUBAGENT_DEPTH = saved;
  }
});

void test("duplicate extension instances share tools until shutdown, then reload registers again", () => {
  const registered: string[][] = [];
  const makePi = (): PiHost => {
    const tools: string[] = [];
    registered.push(tools);
    return {
      registerTool: (tool) => {
        tools.push(tool.name);
      },
      on: (_event, handler) => {
        shutdownHandlers.add(handler);
      },
    };
  };
  const deps = {
    loadAgents: () => [
      { name: "scout", description: "d", tools: null, prompt: "p" },
    ],
  };

  subagentExtension(makePi(), deps);
  subagentExtension(makePi(), deps);

  assert.deepEqual(registered, [["ask_question", "subagent"], []]);

  fireSessionShutdown();

  subagentExtension(makePi(), deps);

  assert.deepEqual(registered, [
    ["ask_question", "subagent"],
    [],
    ["ask_question", "subagent"],
  ]);
});

void test("independent tool-registration module copies share deduplication and shutdown reset", async () => {
  fireSessionShutdown();
  const directory = mkdtempSync(join(tmpdir(), "pi-tool-registration-"));
  try {
    const copiedPath = join(directory, "tool-registration.mjs");
    copyFileSync(
      new URL("./tool-registration.mjs", import.meta.url),
      copiedPath,
    );
    const imported: unknown = await import(pathToFileURL(copiedPath).href);
    assert.ok(isToolRegistrationModule(imported));

    const registered: string[][] = [];
    const makePi = (): PiHost => {
      const tools: string[] = [];
      registered.push(tools);
      return {
        registerTool: (tool) => {
          tools.push(tool.name);
        },
        on: (_event, handler) => {
          shutdownHandlers.add(handler);
        },
      };
    };
    const tool: AskQuestionToolDefinition = {
      name: "ask_question",
      label: "Ask Question",
      description: "Ask a question",
      parameters: { type: "object", properties: {} },
      execute: () => Promise.resolve({ content: [], details: undefined }),
    };

    registerToolOnce(makePi(), "ask_question", tool);
    imported.registerToolOnce(makePi(), "ask_question", tool);

    assert.deepEqual(registered, [["ask_question"], []]);

    fireSessionShutdown();

    imported.registerToolOnce(makePi(), "ask_question", tool);

    assert.deepEqual(registered, [["ask_question"], [], ["ask_question"]]);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
