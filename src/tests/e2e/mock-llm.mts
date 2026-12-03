// A scripted model for end-to-end hook tests, so no harness needs a login. It speaks the OpenAI Responses API
// (Codex) and Chat Completions (opencode, pi, Copilot CLI). The first turn of a conversation calls the harness's shell tool
// with MOCK_COMMAND; once the request carries that call's result, it records the result in MOCK_LOG and answers
// "done". MOCK_SCRIPT (oh-my-pi's smoke) scripts whole conversations instead: see `script`.
// Usage: MOCK_COMMAND='pip install x' MOCK_LOG=/tmp/log.jsonl node mock-llm.mjs <port>
import { appendFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { createServer, type ServerResponse } from "node:http";

const command = process.env.MOCK_COMMAND ?? "echo hello";
const log = (entry: Record<string, unknown>): void => {
  if (process.env.MOCK_LOG) {
    appendFileSync(process.env.MOCK_LOG, JSON.stringify(entry) + "\n");
  }
};

interface ToolArg {
  name?: string;
  type?: string;
  function?: { name?: string };
  tools?: { name?: string }[];
}

interface ShellCallResult {
  name: string;
  namespace?: string;
  args: Record<string, unknown>;
  // Scripted calls carry their step, so two calls of one conversation never share an id.
  step?: number;
}

// One reply of a scripted conversation: a tool call, a text, or a stream that starts and never ends (an abort test).
interface ScriptStep {
  tool?: string;
  args?: Record<string, unknown>;
  text?: string;
  hang?: boolean;
  // A reply streamed as these text deltas, `gapMs` apart: the first reaches the host long before the last.
  chunks?: string[];
  gapMs?: number;
}

// The shell tool each harness offers, and the arguments it takes.
function shellCall(tools: ToolArg[] = []): ShellCallResult | null {
  const names = tools
    .map((t) => t.name ?? t.function?.name ?? "")
    .filter(Boolean);
  // MOCK_SUBAGENT=1: delegate to scout through the `subagent` tool, so its child session runs too: pi takes a `task`,
  // opencode 2 a `description` and a `prompt` (MOCK_SUBAGENT=prompt).
  if (process.env.MOCK_SUBAGENT && names.includes("subagent"))
    return {
      name: "subagent",
      args:
        process.env.MOCK_SUBAGENT === "prompt"
          ? {
              agent: "scout",
              description: "run the command",
              prompt: "run the command",
            }
          : { agent: "scout", task: "run the command" },
    };
  // MOCK_SPAWN='{"agent_type":…}': call Codex's spawn_agent (in its multi_agent namespace) with those arguments.
  const spawnNs = tools.find(
    (t) =>
      t.type === "namespace" && t.tools?.some((f) => f.name === "spawn_agent"),
  );
  if (process.env.MOCK_SPAWN && spawnNs?.name)
    return {
      name: "spawn_agent",
      namespace: spawnNs.name,
      args: JSON.parse(process.env.MOCK_SPAWN) as Record<string, unknown>,
    };
  // MOCK_SKILL=<name>: load that skill through the `skill` tool (a slash prompt in `copilot -p` or `opencode run` loads
  // none); MOCK_SKILL_KEY names its argument (Copilot `skill`, opencode 2 `id`).
  if (process.env.MOCK_SKILL && names.includes("skill"))
    return {
      name: "skill",
      args: { [process.env.MOCK_SKILL_KEY ?? "skill"]: process.env.MOCK_SKILL },
    };
  if (names.includes("exec_command"))
    return { name: "exec_command", args: { cmd: command } };
  // Copilot CLI offers `powershell` instead of `bash` on Windows, opencode 2 `shell`, with the same arguments.
  const bash = names.find((n) => /^(bash|powershell|shell)$/i.test(n));
  if (bash)
    return { name: bash, args: { command, description: "run the command" } };
  return null;
}

interface BodyInputItem {
  type?: string;
  output?: string | { content?: string } | null;
}

interface BodyMessageItem {
  role?: string;
  content?: unknown;
}

interface RequestBody {
  input?: BodyInputItem[];
  messages?: BodyMessageItem[];
  tools?: ToolArg[];
  [k: string]: unknown;
}

// The text of the shell call's result, when the conversation already has one.
function toolResult(body: RequestBody): string | null {
  for (const item of body.input ?? []) {
    if (item.type === "function_call_output") {
      const out =
        typeof item.output === "object" && item.output !== null
          ? item.output.content
          : item.output;
      return out ?? "";
    }
  }
  for (const m of body.messages ?? []) {
    if (m.role === "tool")
      return typeof m.content === "string"
        ? m.content
        : JSON.stringify(m.content);
  }
  return null;
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const isStep = (v: unknown): v is ScriptStep => isRecord(v);

// MOCK_SCRIPT='{"<marker>":[step, ...]}': a conversation whose user messages contain <marker> follows that list, one
// step per assistant message already in it (a tool step is followed by the tool's result, so the next request is the
// next step; a wake-up turn after a text step is the one after). A request with no marker keeps the MOCK_COMMAND flow.
function script(body: RequestBody): { step: ScriptStep; index: number } | null {
  const raw = process.env.MOCK_SCRIPT;
  if (!raw) return null;
  const parsed: unknown = JSON.parse(raw);
  if (!isRecord(parsed)) return null;
  const messages = body.messages ?? [];
  const user = messages
    .filter((m) => m.role === "user")
    .flatMap((m) => strings(m.content))
    .join("\n");
  const index = messages.filter((m) => m.role === "assistant").length;
  for (const [marker, steps] of Object.entries(parsed)) {
    if (!user.includes(marker) || !Array.isArray(steps)) continue;
    const step = steps.filter(isStep)[index];
    return { step: step ?? { text: "done" }, index };
  }
  return null;
}

// Every tool message's text, in order: the scripted tests read each result, not only the first.
function toolResults(body: RequestBody): string[] {
  return (body.messages ?? [])
    .filter((m) => m.role === "tool")
    .map((m) =>
      typeof m.content === "string" ? m.content : JSON.stringify(m.content),
    );
}

const strings = (v: unknown): string[] =>
  typeof v === "string"
    ? [v]
    : v && typeof v === "object"
      ? Object.values(v).flatMap(strings)
      : [];

const sse = (res: ServerResponse, data: unknown, event?: string): void => {
  res.write(
    `${event ? `event: ${event}\n` : ""}data: ${typeof data === "string" ? data : JSON.stringify(data)}\n\n`,
  );
};

function responses(
  res: ServerResponse,
  call: ShellCallResult | null,
  text: string,
): void {
  const ev = (type: string, d: Record<string, unknown>): void => {
    sse(res, { type, ...d }, type);
  };
  ev("response.created", { response: { id: "r1" } });
  const item = call
    ? {
        type: "function_call",
        id: "fc1",
        call_id: `call_${String(call.step ?? 1)}`,
        name: call.name,
        ...(call.namespace ? { namespace: call.namespace } : {}),
        arguments: JSON.stringify(call.args),
      }
    : {
        type: "message",
        role: "assistant",
        id: "m1",
        content: [{ type: "output_text", text }],
      };
  ev("response.output_item.done", { item });
  ev("response.completed", {
    response: {
      id: "r1",
      usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
    },
  });
}

// A streamed text reply in several deltas with a pause between them, so the host draws each partial text.
async function chunked(
  res: ServerResponse,
  chunks: string[],
  gapMs: number,
): Promise<void> {
  const chunk = (
    delta: Record<string, unknown>,
    finish: string | null = null,
  ): void => {
    sse(res, {
      id: "c1",
      object: "chat.completion.chunk",
      created: 0,
      model: "mock",
      choices: [{ index: 0, delta, finish_reason: finish }],
    });
  };
  for (const [i, text] of chunks.entries()) {
    if (i > 0)
      await new Promise((resolve) => {
        setTimeout(resolve, gapMs);
      });
    chunk(i === 0 ? { role: "assistant", content: text } : { content: text });
  }
  chunk({}, "stop");
  sse(res, {
    id: "c1",
    object: "chat.completion.chunk",
    created: 0,
    model: "mock",
    choices: [],
    usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
  });
  sse(res, "[DONE]");
  res.end();
}

// A chat stream that says "working" and then never finishes, until the client aborts it.
function hang(res: ServerResponse): void {
  sse(res, {
    id: "c1",
    object: "chat.completion.chunk",
    created: 0,
    model: "mock",
    choices: [{ index: 0, delta: { role: "assistant", content: "working" } }],
  });
}

function chat(
  res: ServerResponse,
  call: ShellCallResult | null,
  text: string,
): void {
  const chunk = (
    delta: Record<string, unknown>,
    finish: string | null = null,
  ): void => {
    sse(res, {
      id: "c1",
      object: "chat.completion.chunk",
      created: 0,
      model: "mock",
      choices: [{ index: 0, delta, finish_reason: finish }],
    });
  };
  if (call)
    chunk({
      role: "assistant",
      tool_calls: [
        {
          index: 0,
          id: `call_${String(call.step ?? 1)}`,
          type: "function",
          function: { name: call.name, arguments: JSON.stringify(call.args) },
        },
      ],
    });
  else chunk({ role: "assistant", content: text });
  chunk({}, call ? "tool_calls" : "stop");
  sse(res, {
    id: "c1",
    object: "chat.completion.chunk",
    created: 0,
    model: "mock",
    choices: [],
    usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
  });
  sse(res, "[DONE]");
}

createServer((req, res) => {
  let raw = "";
  req.on("data", (c: Buffer) => {
    raw += c.toString();
  });
  req.on("end", () => {
    let body: RequestBody = {};
    try {
      body = JSON.parse(raw || "{}") as RequestBody;
    } catch {
      // not JSON: answer with text
    }
    if (req.method === "GET") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          object: "list",
          data: [{ id: "mock", object: "model" }],
        }),
      );
      return;
    }
    // MOCK_PLUGIN_UPDATE=<dir>: a plugin version that appears once the session runs (a manifest only), as an update would.
    if (
      process.env.MOCK_PLUGIN_UPDATE &&
      !existsSync(process.env.MOCK_PLUGIN_UPDATE)
    ) {
      mkdirSync(join(process.env.MOCK_PLUGIN_UPDATE, ".claude-plugin"), {
        recursive: true,
      });
      writeFileSync(
        join(process.env.MOCK_PLUGIN_UPDATE, ".claude-plugin", "plugin.json"),
        JSON.stringify({ version: basename(process.env.MOCK_PLUGIN_UPDATE) }),
      );
    }
    const result = toolResult(body);
    const scripted = script(body);
    const call: ShellCallResult | null = scripted
      ? scripted.step.tool
        ? {
            name: scripted.step.tool,
            args: scripted.step.args ?? {},
            step: scripted.index,
          }
        : null
      : result === null
        ? shellCall(body.tools)
        : null;
    // prompt: every string the harness sent, so run.mjs can look for each skill and agent it must offer.
    log({
      url: req.url,
      call: call?.name ?? null,
      result,
      results: toolResults(body),
      prompt: strings(body).join("\n"),
    });
    res.writeHead(200, { "content-type": "text/event-stream" });
    if (scripted?.step.chunks) {
      void chunked(res, scripted.step.chunks, scripted.step.gapMs ?? 300);
      return;
    }
    if (scripted?.step.hang) {
      hang(res);
      return;
    }
    const text = scripted?.step.text ?? "done";
    if (req.url?.includes("/responses")) {
      responses(res, call, text);
    } else {
      chat(res, call, text);
    }
    res.end();
  });
})
  // A taken port exits non-zero; `ready` on stdout tells the runner it may start the harness.
  .on("error", () => {
    process.exit(1);
  })
  .listen(Number(process.argv[2] ?? 4011), "127.0.0.1", () => {
    process.stdout.write("ready\n");
  });

// MOCK_STDIN_LIFELINE=1 (run.mjs sets it): exit when stdin closes, which happens when the runner ends however it ends.
if (process.env.MOCK_STDIN_LIFELINE) {
  process.stdin
    .on("end", () => {
      process.exit(0);
    })
    .on("error", () => {
      process.exit(0);
    })
    .resume();
}
