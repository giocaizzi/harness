// A stand-in for one harness process in the mesh end-to-end test. It is a real, long-lived process (so the mesh sees a
// real pid), controlled over stdin with one JSON command per line and answering one JSON line per command:
//   {"op":"hook","harness":"claude","event":"UserPromptSubmit","payload":{...}}   run the command hook as a child of this
//                                                              process, the way Claude Code, Codex and the like do
//   {"op":"cli","args":["list"]}                              run the agent CLI as a child, the way a shell tool does
//   {"op":"event","name":"before_agent_start","args":[...]}   fire an in-process extension handler (pi, OMP, opencode);
//                                                              the reply carries its return `value` and the (possibly mutated) `args`
// `--kind=<claude|codex|antigravity>` hosts command hooks; `--kind=<omp|pi|opencode>` loads that adapter in-process.

import { spawnSync } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

import { isRecord } from "../../plugins/mesh/core/schema.mjs";
import ompExtension from "../../plugins/mesh/adapters/omp.mjs";
import { meshDefinition } from "../../plugins/mesh/adapters/opencode.mjs";
import piExtension from "../../plugins/mesh/adapters/pi.mjs";

const root = join(
  fileURLToPath(new URL("../../plugins/mesh/", import.meta.url)),
);
const kind =
  process.argv.find((a) => a.startsWith("--kind="))?.slice(7) ?? "claude";

type Handler = (...args: never[]) => unknown;
const handlers = new Map<string, Handler>();
const capture = {
  on: (name: string, fn: Handler): void => void handlers.set(name, fn),
};

if (kind === "omp") ompExtension(capture);
if (kind === "pi") piExtension(capture);
if (kind === "opencode") {
  await meshDefinition().setup({
    location: { directory: process.env.MESH_E2E_CWD ?? process.cwd() },
    session: {
      hook: (name: "prompt" | "context", callback: never): Promise<void> => {
        handlers.set(name, callback);
        return Promise.resolve();
      },
    },
  });
}

const run = (
  script: string[],
  input?: string,
): { code: number; out: string; err: string } => {
  const result = spawnSync(process.execPath, script, {
    encoding: "utf8",
    input,
    cwd: process.env.MESH_E2E_CWD,
  });
  return { code: result.status ?? -1, out: result.stdout, err: result.stderr };
};

const reply = (value: unknown): void => {
  process.stdout.write(`${JSON.stringify(value)}\n`);
};

async function answer(command: unknown): Promise<unknown> {
  if (!isRecord(command)) return { error: "not a command" };
  if (command.op === "hook") {
    return run(
      [
        join(root, "hooks", "mesh.mjs"),
        String(command.event),
        `--harness=${String(command.harness)}`,
      ],
      JSON.stringify(command.payload ?? {}),
    );
  }
  if (command.op === "cli") {
    return run([
      join(root, "skills", "mesh", "scripts", "mesh.mjs"),
      ...(command.args as string[]),
    ]);
  }
  if (command.op === "event") {
    const handler = handlers.get(String(command.name));
    if (handler === undefined)
      return { error: `no handler ${String(command.name)}` };
    const args = command.args as unknown[];
    const value = await (handler as (...a: unknown[]) => unknown)(...args);
    // `args` comes back too: opencode's hooks answer by mutating the output object they are given.
    return { value: value ?? null, args };
  }
  return { error: "unknown op" };
}

process.stdout.write(`${JSON.stringify({ ready: true, pid: process.pid })}\n`);
const lines = createInterface({ input: process.stdin });
for await (const line of lines) {
  try {
    reply(await answer(JSON.parse(line)));
  } catch (error) {
    reply({ error: error instanceof Error ? error.message : String(error) });
  }
}
