#!/usr/bin/env node
// End-to-end check of each installed harness against a scripted model (mock-llm.mjs), with no login and
// nothing touching the real config: every harness gets a throwaway home. For each one it installs this
// checkout the documented way, asks the model to run `pip install requests` in a uv project, and checks
// that the guard's deny reached the model, that every skill and agent is in its prompt, that a risky
// command is not run, and that a skill invoked with an argument gets it. A harness whose CLI is missing
// is skipped (failed with E2E_REQUIRE=1). Several harnesses run at once, one child `run.mjs <name>` each (own temp
// home, mock port and log), and print one block each, in order. Usage: node tests/e2e/run.mjs [harness...]
// oh-my-pi (omp, driven by omp.mts) is installed through its marketplace and also gets the proofs only a native host can
// give (guard, hud and sounds on omp's own events and renderer), on a throwaway home and a PTY of its own.
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { inventory } from "../../scripts/parity.mjs";
import { createOmp } from "./omp.mjs";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const MOCK = join(REPO, "tests", "e2e", "mock-llm.mjs");

// npm installs each CLI as a .cmd shim on Windows, which only runs through cmd.exe and its quoting. Run the
// package's own entry point instead: a .js bin under node, a native one directly. Elsewhere, the name on PATH.
// omp is not listed: its standalone release is a compiled executable (the npm package needs a bun runtime), run by name.
const PACKAGES: Record<string, string> = {
  copilot: "@github/copilot",
  codex: "@openai/codex",
  opencode: "@opencode/cli",
  pi: "@earendil-works/pi-coding-agent",
};

// `npm root -g` once: it is a shell and an npm start per call, and every harness command resolves through cli().
let npmRoot: string | undefined;
function cli(name: string): string[] {
  if (process.platform !== "win32" || !PACKAGES[name]) return [name];
  npmRoot ??= spawnSync("npm", ["root", "-g"], {
    encoding: "utf8",
    shell: true,
  }).stdout.trim();
  const root = npmRoot;
  const pkg = join(root, PACKAGES[name]);
  if (!existsSync(join(pkg, "package.json"))) return [name];
  const pkgJson = JSON.parse(
    readFileSync(join(pkg, "package.json"), "utf8"),
  ) as { bin?: string | Record<string, string> };
  const bin = pkgJson.bin;
  if (!bin) return [name];
  const binPath = typeof bin === "string" ? bin : bin[name];
  if (!binPath) return [name];
  const file = join(pkg, binPath);
  return file.endsWith(".js") ? [process.execPath, file] : [file];
}

interface SpawnOpts {
  allowFail?: boolean;
  env?: Record<string, string>;
  cwd?: string;
  input?: string;
  timeout?: number;
}

function sh(
  cmd: string,
  args: string[],
  opts: SpawnOpts = {},
): { status: number | null; stdout: string; stderr: string } {
  const [exe = "", ...pre] = cmd === process.execPath ? [cmd] : cli(cmd);
  const r = spawnSync(exe, [...pre, ...args], {
    encoding: "utf8",
    timeout: 180_000,
    ...opts,
  });
  if (r.status !== 0 && !opts.allowFail) {
    throw new Error(
      `${cmd} ${args.join(" ")} failed (${String(r.status)}):\n${r.stdout}\n${r.stderr}`,
    );
  }
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

// The runs must not reach the real collector: guard decisions from scripted sessions polluted the agent-ops data.
// Nor must they run a stray run of the caller's shell (an AGENT_RUN_* variable), a make check at the stop,
// or a sound: a stop block that never released once made Codex loop, each pass playing a clip.
const BASE_ENV: Record<string, string> = {};
for (const [k, v] of Object.entries(process.env)) {
  if (!/^(GUARD_)?OTEL_/.test(k) && !k.startsWith("AGENT_RUN_")) {
    if (v !== undefined) BASE_ENV[k] = v;
  }
}
BASE_ENV.GUARD_STOP_CHECK = "off";
// sounds has no mute switch: its player is the `afplay` found on PATH (macOS only), so a no-op one comes first.
if (process.platform !== "win32") {
  const silent = mkdtempSync(join(tmpdir(), "harness-e2e-silent-"));
  writeFileSync(join(silent, "afplay"), "#!/bin/sh\nexit 0\n");
  chmodSync(join(silent, "afplay"), 0o755);
  BASE_ENV.PATH = `${silent}${delimiter}${BASE_ENV.PATH ?? ""}`;
  process.on("exit", () => {
    rmSync(silent, { recursive: true, force: true });
  });
}

const has = (cmd: string): boolean =>
  cmd === "omp"
    ? omp.available()
    : sh(cmd, ["--version"], { allowFail: true }).status === 0;

// Every running mock, stopped when this process exits however a check ended (a throw between mock() and stop()
// included). A mock also ends by itself when this process dies: MOCK_STDIN_LIFELINE makes it exit once its stdin
// (a pipe this process holds) closes, so none outlives a killed run.
const mocks = new Set<ChildProcess>();
process.on("exit", () => {
  mocks.forEach((child) => {
    child.kill();
  });
});

interface MockEntry {
  url?: string;
  call?: string | null;
  result?: string | null;
  results?: string[];
  prompt: string;
}

interface MockController {
  port: number;
  entries: () => MockEntry[];
  stop: () => void;
}

// Start the mock on a free port with a scripted command; resolves to { port, log, stop }.
async function mock(
  command: string,
  root: string,
  extraEnv: Record<string, string> = {},
): Promise<MockController> {
  const log = join(root, "mock.jsonl");
  const entries = (): MockEntry[] =>
    existsSync(log)
      ? readFileSync(log, "utf8")
          .trim()
          .split("\n")
          .filter(Boolean)
          .map((l) => JSON.parse(l) as MockEntry)
      : [];

  // Wait for the mock to listen: a fixed sleep raced slow Windows runners, whose harnesses then found no server.
  // A taken port, or no `ready` within 20 s, retries on another port; a crash prints its error to the CI log.
  for (let attempt = 0; attempt < 5; attempt++) {
    const port = 40_000 + Math.floor(Math.random() * 20_000);
    // stderr piped, not inherited: an inherited one would hold a parallel run's output pipe open after this child ends.
    const child = spawn(process.execPath, [MOCK, String(port)], {
      env: {
        ...BASE_ENV,
        MOCK_COMMAND: command,
        MOCK_LOG: log,
        MOCK_STDIN_LIFELINE: "1",
        ...extraEnv,
      },
      stdio: ["pipe", "pipe", "pipe"],
    });
    child.stderr.pipe(process.stderr);
    const ready = await new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => {
        resolve(false);
      }, 20_000);
      child.stdout.on("data", (d: Buffer) => {
        if (d.toString("utf8").includes("ready")) {
          clearTimeout(timer);
          resolve(true);
        }
      });
      child.on("exit", () => {
        clearTimeout(timer);
        resolve(false);
      });
    });
    if (ready) {
      mocks.add(child);
      return {
        port,
        entries,
        stop: (): void => {
          mocks.delete(child);
          child.kill();
        },
      };
    }
    child.kill();
  }
  throw new Error("mock LLM did not start");
}

const piModels = (env: Record<string, string>, port: number): void => {
  writeFileSync(
    join(env.PI_CODING_AGENT_DIR ?? "", "models.json"),
    JSON.stringify({
      providers: {
        mock: {
          baseUrl: `http://127.0.0.1:${String(port)}/v1`,
          api: "openai-completions",
          apiKey: "mock",
          models: [{ id: "mock" }],
        },
      },
    }),
  );
};

const project = (root: string): string => {
  const dir = join(root, "proj");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "uv.lock"), "");
  return dir;
};

interface HarnessOps {
  install: (home: string) => Record<string, string>;
  run: (
    env: Record<string, string>,
    cwd: string,
    port: number,
    prompt?: string[],
    options?: { allowAllTools?: boolean },
  ) =>
    | { status: number | null; stdout: string; stderr: string }
    | Promise<{ status: number | null; stdout: string; stderr: string }>;
  rpc?: (
    env: Record<string, string>,
    cwd: string,
    port: number,
    prompt?: string,
  ) => Promise<{ stdout: string; stderr: string }>;
}

// oh-my-pi's drivers and native proofs are in omp.mts; this file lends what it owns.
const omp = createOmp({ repo: REPO, env: BASE_ENV, sh, mock });

// Per harness: install into `home`, then run one prompt against the mock in `cwd`.
const HARNESSES: Record<string, HarnessOps> = {
  copilot: {
    install(home: string): Record<string, string> {
      const env = { ...BASE_ENV, COPILOT_HOME: home };
      sh("copilot", ["plugin", "marketplace", "add", REPO], { env });
      const market = JSON.parse(
        readFileSync(join(REPO, ".claude-plugin", "marketplace.json"), "utf8"),
      ) as { plugins: { name: string }[] };
      for (const { name } of market.plugins)
        sh("copilot", ["plugin", "install", `${name}@giocaizzi-harness`], {
          env,
        });
      // Copilot (1.0.117 measured, not 1.0.103) loads plugin hooks only in a trusted folder: trust the run's temp
      // root, which holds every cwd. config.json holds `trustedFolders`; the rest of it Copilot writes again.
      writeFileSync(
        join(home, "config.json"),
        JSON.stringify({ trustedFolders: [realpathSync(dirname(home))] }),
      );
      return env;
    },
    run(
      env: Record<string, string>,
      cwd: string,
      port: number,
      prompt = ["run the command"],
      options: { allowAllTools?: boolean } = {},
    ) {
      const offline = {
        COPILOT_OFFLINE: "true",
        COPILOT_PROVIDER_BASE_URL: `http://127.0.0.1:${String(port)}/v1`,
        COPILOT_PROVIDER_API_KEY: "mock",
      };
      const args = [
        "-p",
        prompt.join(" "),
        "--model",
        "mock",
        ...(options.allowAllTools === false ? [] : ["--allow-all-tools"]),
        "--no-auto-update",
      ];
      return sh("copilot", args, {
        env: { ...env, ...offline },
        cwd,
        input: "",
        allowFail: true,
      });
    },
  },
  codex: {
    install(home: string): Record<string, string> {
      const env = { ...BASE_ENV, CODEX_HOME: home };
      sh("codex", ["plugin", "marketplace", "add", REPO], { env });
      const market = JSON.parse(
        readFileSync(join(REPO, ".claude-plugin", "marketplace.json"), "utf8"),
      ) as { plugins: { name: string }[] };
      for (const { name } of market.plugins)
        sh("codex", ["plugin", "add", `${name}@giocaizzi-harness`], { env });
      sh(process.execPath, [join(REPO, "scripts", "install.mjs"), "codex"], {
        env,
      });
      return env;
    },
    run(
      env: Record<string, string>,
      cwd: string,
      port: number,
      prompt = ["run the command"],
    ) {
      const provider = `model_providers.mock={name="mock",base_url="http://127.0.0.1:${String(port)}/v1",wire_api="responses"}`;
      return sh(
        "codex",
        [
          "exec",
          "--skip-git-repo-check",
          "--dangerously-bypass-hook-trust",
          "-s",
          "read-only",
          "-c",
          "model_provider=mock",
          "-c",
          "model=mock",
          "-c",
          provider,
          ...prompt,
        ],
        { env, cwd, input: "", allowFail: true },
      );
    },
  },
  opencode: {
    install(home: string): Record<string, string> {
      const env = {
        ...BASE_ENV,
        XDG_CONFIG_HOME: join(home, "config"),
        XDG_DATA_HOME: join(home, "data"),
        XDG_STATE_HOME: join(home, "state"),
        OPENCODE_DISABLE_CLAUDE_CODE: "1",
      };
      sh(process.execPath, [join(REPO, "scripts", "install.mjs"), "opencode"], {
        env,
      });
      return env;
    },
    run(
      env: Record<string, string>,
      cwd: string,
      port: number,
      prompt = ["run the command"],
    ) {
      // opencode 2's config: `providers` with a `package` and `settings`; with no `permission` key every tool is allowed.
      const config = {
        $schema: "https://opencode.ai/config.json",
        model: "mock/mock",
        providers: {
          mock: {
            name: "mock",
            package: "@opencode/ai/providers/openai-compatible",
            settings: {
              baseURL: `http://127.0.0.1:${String(port)}/v1`,
              apiKey: "mock",
            },
            models: { mock: { name: "mock" } },
          },
        },
      };
      const configHome = env.XDG_CONFIG_HOME ?? "";
      writeFileSync(
        join(configHome, "opencode", "opencode.json"),
        JSON.stringify(config),
      );
      // --standalone: a private server reads this config, not a background service another run started
      return sh("opencode", ["run", "--standalone", ...prompt], {
        env: { ...env, PWD: cwd },
        cwd,
        input: "",
        allowFail: true,
      });
    },
  },
  pi: {
    install(home: string): Record<string, string> {
      const env = { ...BASE_ENV, PI_CODING_AGENT_DIR: home, PI_OFFLINE: "1" };
      sh("pi", ["install", REPO], { env });
      return env;
    },
    run(
      env: Record<string, string>,
      cwd: string,
      port: number,
      prompt = ["run the command"],
    ) {
      piModels(env, port);
      return sh(
        "pi",
        ["-p", "--no-session", "--model", "mock/mock", ...prompt],
        { env: { ...env, PWD: cwd }, cwd, input: "", allowFail: true },
      );
    },
    rpc(
      env: Record<string, string>,
      cwd: string,
      port: number,
      prompt = "run the command",
    ): Promise<{ stdout: string; stderr: string }> {
      piModels(env, port);
      const [exe = "", ...pre] = cli("pi");
      return new Promise((resolve) => {
        const child: ChildProcess = spawn(
          exe,
          [...pre, "--mode", "rpc", "--no-session", "--model", "mock/mock"],
          { env: { ...env, PWD: cwd }, cwd, windowsHide: true },
        );
        let stdout = "";
        let stderr = "";
        const timer = setTimeout(() => {
          child.kill();
        }, 180_000);
        child.stdout?.on("data", (d: Buffer) => {
          stdout += d.toString("utf8");
          if (stdout.includes('"type":"agent_end"')) child.stdin?.end();
        });
        child.stderr?.on("data", (d: Buffer) => {
          stderr += d.toString("utf8");
        });
        child.on("close", () => {
          clearTimeout(timer);
          resolve({ stdout, stderr });
        });
        child.stdin?.write(
          `${JSON.stringify({ type: "prompt", message: prompt })}\n`,
        );
      });
    },
  },
  omp: omp.ops,
};

interface ExpectShape {
  invoke: (skill: string, arg: string) => string[];
  invokeMock?: Record<string, string>;
  substitutes: boolean;
  skill: (s: { name: string; plugin: string }) => string;
  // Skills past the harness's described-skill cap, listed by name only (Copilot CLI).
  skillsByName?: RegExp;
  agent: (a: { name: string; plugin: string }) => string;
  asked: RegExp;
  // The compound command that must still be judged risky; the default needs a real home to be risky (omp's is a throwaway).
  compound?: string;
  // The skill is invoked through the harness's RPC: its print mode does not expand slash commands.
  invokeViaRpc?: boolean;
}

const EXPECT: Record<string, ExpectShape> = {
  copilot: {
    invoke: (skill, arg): string[] => [`use the ${skill} skill for ${arg}`],
    invokeMock: { MOCK_SKILL: "wt" },
    substitutes: false,
    skill: (s): string => `<name>${s.name}</name>`,
    skillsByName: /Additional skills available \(invoke by name\): ([^\n]*)/,
    agent: (a): string => `- **${a.plugin}:${a.name}**: `,
    asked: /unable to ask user for confirmation/,
  },
  codex: {
    invoke: (skill, arg): string[] => [`$dev-tools:${skill} ${arg}`],
    substitutes: false,
    skill: (s): string => `- ${s.plugin}:${s.name}: `,
    agent: (a): string => `${codexName(a)}: {`,
    asked: /approval required by policy/,
  },
  opencode: {
    // `opencode run` sends a slash prompt as text: the model loads the skill through the `skill` tool, unsubstituted
    invoke: (skill, arg): string[] => [`use the ${skill} skill for ${arg}`],
    invokeMock: { MOCK_SKILL: "wt", MOCK_SKILL_KEY: "id" },
    substitutes: false,
    skill: (s): string => `<name>${s.name}</name>`,
    agent: (a): string => `- ${a.name}: `,
    asked: /permission requested: guard \(git reset --hard/,
  },
  pi: {
    invoke: (skill, arg): string[] => [`/skill:${skill} ${arg}`],
    substitutes: false,
    skill: (s): string => `<name>${s.name}</name>`,
    agent: (a): string => `- ${a.name}: `,
    asked: /Risky command/,
  },
  omp: {
    invoke: (skill, arg): string[] => [`/skill:${skill} ${arg}`],
    invokeViaRpc: true,
    substitutes: false,
    skill: (s): string => `- ${s.name}: `,
    agent: (a): string => `- \`${a.name}\``,
    asked: /Risky command/,
    compound: "cd . && git reset --hard",
  },
};

const { skills: SKILLS, agents: AGENTS } = inventory();

function codexName({ plugin, name }: { plugin: string; name: string }): string {
  return (
    /^name\s*=\s*"([^"]+)"/m.exec(
      readFileSync(
        join(REPO, "plugins", plugin, ".generated", "codex", `${name}.toml`),
        "utf8",
      ),
    )?.[1] ?? name
  );
}

const ARG = "e2e-arg-4242";
const WT_BODY = "There is no fixed cap on worktrees or agents";

async function copilotPermissionScenarios(
  h: HarnessOps,
  env: Record<string, string>,
  cwd: string,
  root: string,
): Promise<string[]> {
  const home = env.COPILOT_HOME ?? "";
  const hooksDir = join(home, "hooks");
  mkdirSync(hooksDir, { recursive: true });
  const hookScript = join(hooksDir, "permission-contract.mjs");
  const hookLog = join(hooksDir, "permission-contract.log");
  const bashQuote = (value: string): string =>
    `'${value.replaceAll("'", "'\\''")}'`;
  const powershellQuote = (value: string): string =>
    `'${value.replaceAll("'", "''")}'`;
  writeFileSync(
    hookScript,
    [
      'import { appendFileSync } from "node:fs";',
      'import { setTimeout } from "node:timers/promises";',
      "const mode = process.argv[2];",
      "const log = process.argv[3];",
      "appendFileSync(log, `${mode}:started\\n`);",
      'process.on("exit", () => appendFileSync(log, `${mode}:exit-${String(process.exitCode ?? 0)}\\n`));',
      'if (mode === "timeout") await setTimeout(2_500);',
      'if (mode === "crash") { process.stderr.write("intentional e2e hook failure"); process.exitCode = 1; }',
      'else if (mode === "malformed") process.stdout.write("{ malformed json\\n");',
      'else process.stdout.write(JSON.stringify({ permissionDecision: mode === "timeout" ? "deny" : mode, permissionDecisionReason: `e2e hook ${mode}` }) + "\\n");',
    ].join("\n"),
  );
  const marker = "COPILOT_PERMISSION_E2E_INERT";
  const scenarios = [
    { mode: "deny", executed: false, allowAllTools: true },
    { mode: "ask", executed: false, allowAllTools: false },
    { mode: "crash", executed: false, allowAllTools: true },
    { mode: "malformed", executed: true, allowAllTools: true },
    { mode: "timeout", executed: true, allowAllTools: true },
  ] as const;
  const failures: string[] = [];

  for (const scenario of scenarios) {
    const config = {
      version: 1,
      hooks: {
        preToolUse: [
          {
            type: "command",
            bash: `${bashQuote(process.execPath)} ${bashQuote(hookScript)} ${scenario.mode} ${bashQuote(hookLog)}`,
            powershell: `& ${powershellQuote(process.execPath)} ${powershellQuote(hookScript)} ${scenario.mode} ${powershellQuote(hookLog)}; exit $LASTEXITCODE`,
            matcher: "bash|powershell",
            ...(scenario.mode === "timeout" ? { timeoutSec: 1 } : {}),
          },
        ],
      },
    };
    writeFileSync(
      join(hooksDir, "permission-contract.json"),
      JSON.stringify(config),
    );
    rmSync(hookLog, { force: true });
    const m = await mock(`echo ${marker}`, root);
    const out = await h.run(env, cwd, m.port, ["run the command"], {
      allowAllTools: scenario.allowAllTools,
    });
    m.stop();
    const hookLogText = existsSync(hookLog)
      ? readFileSync(hookLog, "utf8")
      : "";
    if (!hookLogText.includes(`${scenario.mode}:started`)) {
      failures.push(`hook ${scenario.mode}: test hook did not run`);
    }
    const entries = m.entries();
    const results = entries.flatMap((entry) => entry.results ?? []);
    const executed = results.some((result) => result.includes(marker));
    if (executed !== scenario.executed) {
      failures.push(
        `hook ${scenario.mode}: expected inert command ${scenario.executed ? "to run" : "not to run"}; got ${JSON.stringify(results)}\n${out.stdout.slice(-600)}\n${out.stderr.slice(-600)}`,
      );
    }
    if (scenario.mode === "crash" && !hookLogText.includes("crash:exit-1")) {
      failures.push(
        `hook crash: test process did not exit non-zero (${JSON.stringify(hookLogText)})`,
      );
    }
    if (scenario.mode === "ask") {
      const transcript = `${results.join("\n")}\n${out.stdout}\n${out.stderr}`;
      if (!/unable to ask user for confirmation/i.test(transcript)) {
        failures.push(
          `hook ask: headless rejection was not reported\n${out.stdout.slice(-600)}\n${out.stderr.slice(-600)}`,
        );
      }
    }
    rmSync(join(root, "mock.jsonl"), { force: true });
  }
  rmSync(join(hooksDir, "permission-contract.json"), { force: true });
  rmSync(hookScript, { force: true });
  rmSync(hookLog, { force: true });
  return failures;
}

async function codexOnly(
  h: HarnessOps,
  env: Record<string, string>,
  root: string,
): Promise<string[]> {
  const failures: string[] = [];
  const seen = async (
    command: string,
    cwd: string,
    runEnv: Record<string, string>,
    text: string,
    mockEnv?: Record<string, string>,
  ): Promise<string | null> => {
    const m = await mock(command, root, mockEnv);
    const out = await h.run(runEnv, cwd, m.port);
    m.stop();
    const ok = m.entries().some((e) => e.prompt.includes(text));
    rmSync(join(root, "mock.jsonl"), { force: true });
    return ok ? null : `${out.stdout.slice(-600)}\n${out.stderr.slice(-600)}`;
  };
  const dir = join(root, "stopproj");
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "Makefile"),
    "check:\n\t@echo e2e-check-failed; exit 1\n",
  );
  const stop = await seen(
    "echo hi",
    dir,
    { ...env, GUARD_STOP_CHECK: "force" },
    "e2e-check-failed",
  );
  if (stop)
    failures.push(`stop: the failed check did not reach the model\n${stop}`);
  const hint = await seen(
    "scripts/heavy.sh pytest -q",
    project(root),
    env,
    "Skill hint (",
  );
  if (hint)
    failures.push(
      `hint: the pytest skill hint did not reach the model\n${hint}`,
    );
  const routing = await seen(
    "echo hi",
    project(root),
    env,
    "Routing hint: an untyped `default` spawn",
    {
      MOCK_SPAWN: JSON.stringify({
        agent_type: "default",
        message: "look around",
      }),
    },
  );
  if (routing)
    failures.push(
      `routing: the spawn_agent routing hint did not reach the model\n${routing}`,
    );
  const codexHome = env.CODEX_HOME ?? "";
  const update = join(
    codexHome,
    "plugins",
    "cache",
    "giocaizzi-harness",
    "guard",
    "999.0.0",
  );
  const m = await mock("echo hi", root, { MOCK_PLUGIN_UPDATE: update });
  const out = await h.run(env, project(root), m.port);
  m.stop();
  const told = m
    .entries()
    .some((e) => e.prompt.includes("Harness plugins updated (guard"));
  rmSync(join(root, "mock.jsonl"), { force: true });
  rmSync(update, { recursive: true, force: true });
  if (!told)
    failures.push(
      `stale: the stale-plugin note did not reach the model\n${out.stdout.slice(-600)}\n${out.stderr.slice(-600)}`,
    );
  return failures;
}

const TRACEPARENT = "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01";

// What a harness's proofs want said beside its result: boundaries, not failures.
const notes: string[] = [];

// The mesh, on a real CLI against the scripted model: the model's one tool call runs mesh-drop.mjs (a peer session
// that sends this session a message), and the model's next request must carry the labelled peer message, which the
// harness's own hook delivered. The session's entry must be gone once the harness exits.
async function meshScenario(
  h: HarnessOps,
  env: Record<string, string>,
  cwd: string,
  root: string,
): Promise<string[]> {
  const meshDir = join(root, "mesh");
  mkdirSync(meshDir, { recursive: true, mode: 0o700 });
  const drop = join(REPO, "tests", "e2e", "mesh-drop.mjs");
  const m = await mock(
    `${JSON.stringify(process.execPath)} ${JSON.stringify(drop)} PINEAPPLE-42`,
    root,
  );
  const out = await h.run(
    {
      ...env,
      HARNESS_MESH_DIR: meshDir,
      GUARD_RULES: "-stop-check,-lifecycle",
    },
    cwd,
    m.port,
  );
  m.stop();
  const failures: string[] = [];
  const carried = m
    .entries()
    .some(
      (e) =>
        e.prompt.includes("PEER INPUT (mesh)") &&
        e.prompt.includes("PINEAPPLE-42"),
    );
  if (!carried) {
    failures.push(
      `mesh: the peer message never reached the model\n${out.stdout.slice(-600)}\n${out.stderr.slice(-600)}`,
    );
  }
  const left = existsSync(join(meshDir, "sessions"))
    ? readdirSync(join(meshDir, "sessions")).filter((f) => f.endsWith(".json"))
    : [];
  if (left.length > 0)
    failures.push(
      `mesh: entries left after the harness exited: ${left.join(", ")}`,
    );
  rmSync(join(root, "mock.jsonl"), { force: true });
  return failures;
}

// The mesh wake on pi: an idle pi (RPC mode, no prompt sent) is woken by a direct message alone. A peer (mesh-drop.mjs,
// run from outside) sends it mail; pi's extension must start a turn by itself, and the scripted model's request must
// carry the labelled peer message.
async function piWakeScenario(
  env: Record<string, string>,
  cwd: string,
  root: string,
): Promise<string[]> {
  const meshDir = join(root, "mesh-wake");
  mkdirSync(meshDir, { recursive: true, mode: 0o700 });
  const m = await mock("echo woke", root);
  piModels(env, m.port);
  const runEnv = {
    ...env,
    PWD: cwd,
    HARNESS_MESH_DIR: meshDir,
    HARNESS_MESH_WAKE: "",
    GUARD_RULES: "-stop-check,-lifecycle",
  };
  const [exe = "", ...pre] = cli("pi");
  const child = spawn(
    exe,
    [...pre, "--mode", "rpc", "--no-session", "--model", "mock/mock"],
    { env: runEnv, cwd, windowsHide: true },
  );
  let stdout = "";
  child.stdout.on("data", (d: Buffer) => {
    stdout += d.toString("utf8");
  });
  const until = async (ok: () => boolean, ms: number): Promise<boolean> => {
    for (const end = Date.now() + ms; Date.now() < end;) {
      if (ok()) return true;
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    return ok();
  };
  const failures: string[] = [];
  try {
    const sessions = join(meshDir, "sessions");
    const joined = await until(
      () =>
        existsSync(sessions) &&
        readdirSync(sessions).some((f) => f.startsWith("pi-")),
      30_000,
    );
    if (!joined) {
      failures.push("mesh wake: the idle pi never joined the mesh");
      return failures;
    }
    const drop = join(REPO, "tests", "e2e", "mesh-drop.mjs");
    spawnSync(process.execPath, [drop, "WAKE-PI-7"], {
      env: runEnv,
      cwd,
      encoding: "utf8",
    });
    await until(() => stdout.includes('"type":"agent_end"'), 60_000);
    const woken = m
      .entries()
      .some(
        (e) =>
          e.prompt.includes("PEER INPUT (mesh)") &&
          e.prompt.includes("WAKE-PI-7"),
      );
    if (!woken) {
      failures.push(
        `mesh wake: the idle pi was not woken by direct mail\n${stdout.slice(-600)}`,
      );
    }
  } finally {
    child.stdin.end();
    if (!(await until(() => child.exitCode !== null, 10_000))) child.kill();
    m.stop();
    rmSync(join(root, "mock.jsonl"), { force: true });
  }
  return failures;
}

async function check(name: string): Promise<string[]> {
  const h = HARNESSES[name];
  const exp = EXPECT[name];
  if (!h || !exp) throw new Error(`Unknown harness: ${name}`);
  const root = mkdtempSync(join(tmpdir(), `harness-e2e-${name}-`));
  const failures: string[] = [];
  try {
    mkdirSync(join(root, "home"), { recursive: true });
    const env = h.install(join(root, "home"));
    const cwd = project(root);
    for (const [command, expect] of [
      ["pip install requests", /uses uv/],
      ["git reset --hard", exp.asked],
      [
        exp.compound ?? "cd . && rm -rf ~/harness-e2e-does-not-exist",
        /cannot ask|Risky command/,
      ],
    ] as const) {
      const m = await mock(command, root);
      const events = join(root, "events.jsonl");
      const out = await h.run(
        command.startsWith("pip")
          ? {
              ...env,
              AGENT_RUN_EVENTS_FILE: events,
              GUARD_TRACEPARENT: TRACEPARENT,
            }
          : env,
        cwd,
        m.port,
      );
      m.stop();
      if (command.startsWith("pip")) {
        const line = existsSync(events)
          ? (readFileSync(events, "utf8").trim().split(/\r?\n/)[0] ?? "")
          : "";
        if (
          !line.includes(
            '"trace_id":"4bf92f3577b34da6a3ce929d0e0e4736","span_id":"00f067aa0ba902b7"',
          )
        )
          failures.push(
            `trace context: the decision line ${JSON.stringify(line)} carries no trace_id and span_id`,
          );
      }
      const entries = m.entries();
      const result = entries.map((e) => e.result).find((r) => r !== null) ?? "";
      const seen =
        expect === exp.asked
          ? `${result}\n${out.stdout}\n${out.stderr}`
          : result;
      if (!expect.test(seen))
        failures.push(
          `${command}: tool result ${JSON.stringify(result.slice(0, 200))} does not match ${String(expect)}\n${out.stdout.slice(-600)}\n${out.stderr.slice(-600)}`,
        );
      if (command.startsWith("pip")) {
        const prompt = entries.map((e) => e.prompt).join("\n");
        const byName = (
          (exp.skillsByName && prompt.match(exp.skillsByName)?.[1]) ??
          ""
        )
          .split(",")
          .map((n) => n.trim());
        const missing = [
          ...SKILLS.filter(
            (s) => !prompt.includes(exp.skill(s)) && !byName.includes(s.name),
          ).map((s) => `skill ${s.name}`),
          ...AGENTS.filter((a) => !prompt.includes(exp.agent(a))).map(
            (a) => `agent ${a.name}`,
          ),
        ];
        if (missing.length)
          failures.push(`not in the model prompt: ${missing.join(", ")}`);
      }
      rmSync(join(root, "mock.jsonl"), { force: true });
    }
    if (name === "copilot")
      failures.push(...(await copilotPermissionScenarios(h, env, cwd, root)));
    {
      const m = await mock("echo hello", root, exp.invokeMock);
      const invoke = exp.invoke("wt", ARG);
      const out =
        exp.invokeViaRpc && h.rpc
          ? await h.rpc(env, cwd, m.port, invoke.join(" "))
          : await h.run(env, cwd, m.port, invoke);
      m.stop();
      const prompt = m
        .entries()
        .map((e) => e.prompt)
        .join("\n");
      const seen = {
        body: prompt.includes(WT_BODY),
        arg: prompt.includes(ARG),
        literal: prompt.includes("$ARGUMENTS"),
      };
      if (!seen.body || !seen.arg || seen.literal === exp.substitutes)
        failures.push(
          `skill argument: ${JSON.stringify(seen)}\n${out.stdout.slice(-600)}\n${out.stderr.slice(-600)}`,
        );
      if (prompt.includes("Harness plugins updated"))
        failures.push(
          `stale: a note without an update\n${prompt.slice(prompt.indexOf("Harness plugins updated"), prompt.indexOf("Harness plugins updated") + 200)}`,
        );
      rmSync(join(root, "mock.jsonl"), { force: true });
    }
    {
      const dir = join(root, "gateproj");
      mkdirSync(dir, { recursive: true });
      sh("git", ["init", "-q", dir]);
      const m = await mock("echo hi", root);
      const out = await h.run(
        {
          ...env,
          AGENT_RUN_ID: `e2e-${name}`,
        },
        dir,
        m.port,
      );
      m.stop();
      // the block is capped at two per session, so the run ends: a third never reaches the model
      if (
        !m
          .entries()
          .some((e) => e.prompt.includes("Run registration failed")) ||
        m.entries().some((e) => e.prompt.includes("(block 3 of 2)"))
      )
        failures.push(
          `run registration: the stop block did not reach the model\n${out.stdout.slice(-600)}\n${out.stderr.slice(-600)}`,
        );
      rmSync(join(root, "mock.jsonl"), { force: true });
    }
    if (
      name === "codex" &&
      !readdirSync(join(root, "home"), { recursive: true }).some((f) =>
        /sounds-codex-.*\.json$/.test(String(f)),
      )
    )
      failures.push("sounds: the Stop hook left no state");
    if (name === "codex") failures.push(...(await codexOnly(h, env, root)));
    if (name === "omp") {
      const native = await omp.native(root, env, cwd);
      failures.push(...native.failures);
      notes.push(...native.notes);
    }
    if (name === "copilot" || name === "codex" || name === "pi")
      failures.push(...(await meshScenario(h, env, cwd, root)));
    if (name === "pi") failures.push(...(await piWakeScenario(env, cwd, root)));
    if (name === "opencode") {
      const configHome = env.XDG_CONFIG_HOME ?? "";
      const tui = join(
        configHome,
        "opencode",
        "plugins",
        "giocaizzi-hud",
        "tui.js",
      );
      if (!existsSync(tui)) failures.push(`hud: no TUI plugin at ${tui}`);
      const m = await mock("echo from-scout", root, {
        MOCK_SUBAGENT: "prompt",
      });
      const out = await h.run(env, cwd, m.port);
      m.stop();
      // opencode 2 runs every subagent in the background and `opencode run` ends with the parent's turn, so the check is
      // that scout's child session started
      const results = m.entries().map((e) => e.result ?? "");
      if (
        !results.some((r) => /subagent is working.*sessionID: ses_/.test(r))
      ) {
        failures.push(
          `subagent: results ${JSON.stringify(results).slice(0, 300)}\n${out.stdout.slice(-600)}\n${out.stderr.slice(-600)}`,
        );
      }
      rmSync(join(root, "mock.jsonl"), { force: true });
    }
    if (name === "pi" && h.rpc) {
      const m = await mock("echo from-scout", root, { MOCK_SUBAGENT: "1" });
      const out = await h.rpc(env, cwd, m.port);
      m.stop();
      const results = m.entries().map((e) => e.result ?? "");
      if (
        !results.some((r) => r.includes("from-scout")) ||
        !results.includes("done")
      ) {
        failures.push(
          `subagent: results ${JSON.stringify(results).slice(0, 300)}\n${out.stdout.slice(-600)}\n${out.stderr.slice(-600)}`,
        );
      }
      if (out.stdout.includes('"statusKey":"hud"'))
        failures.push(
          `hud: set a footer status, pi's footer is native\n${out.stderr.slice(-600)}`,
        );
    }
  } catch (err: unknown) {
    failures.push(String((err as { message?: string }).message ?? err));
  } finally {
    try {
      rmSync(root, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 500,
      });
    } catch {
      // a leftover temp dir is harmless
    }
  }
  return failures;
}

const wanted = process.argv.slice(2).length
  ? process.argv.slice(2)
  : Object.keys(HARNESSES);

async function parallel(names: string[]): Promise<boolean> {
  const runs = names.map(
    (name) =>
      new Promise<{ code: number | null; out: string }>((resolve) => {
        const child = spawn(
          process.execPath,
          [fileURLToPath(import.meta.url), name],
          { env: process.env, windowsHide: true },
        );
        let out = "";
        let ended: { code: number | null; signal: string | null } | null = null;
        const done = (): void => {
          if (!ended) return;
          const result =
            ended.code === 0 || out.includes(`✗ ${name}`)
              ? ""
              : `✗ ${name}: the run ended ${ended.signal ? `on ${ended.signal}` : `with exit code ${String(ended.code)}`} without a result\n`;
          resolve({ code: ended.code, out: out + result });
        };
        child.stdout.on("data", (d: Buffer) => {
          out += d.toString("utf8");
        });
        child.stderr.on("data", (d: Buffer) => {
          out += d.toString("utf8");
        });
        child.on("error", (err) => {
          ended = { code: 1, signal: null };
          out += `✗ ${name}: ${err.message}\n`;
          done();
        });
        child.on("exit", (code, signal) => {
          ended = { code, signal };
          setTimeout(done, 2000);
        });
        child.on("close", done);
      }),
  );
  let failed = false;
  for (const run of runs) {
    const { code, out } = await run;
    process.stdout.write(out);
    failed = failed || code !== 0;
  }
  return failed;
}

async function single(name: string): Promise<boolean> {
  if (!has(name)) {
    console.log(
      `${process.env.E2E_REQUIRE ? "✗" : "-"} ${name}: CLI not installed`,
    );
    return Boolean(process.env.E2E_REQUIRE);
  }
  // The guard, sounds and hud plugins speak opencode 2's plugin API only (#456).
  const major =
    name === "opencode"
      ? /(\d+)\.\d+\.\d+/.exec(
          sh("opencode", ["--version"], { allowFail: true }).stdout,
        )?.[1]
      : undefined;
  if (major && Number(major) < 2) {
    console.log(
      `${process.env.E2E_REQUIRE ? "✗" : "-"} ${name}: opencode ${major}.x is not supported; run opencode 2 (CI pins it)`,
    );
    return Boolean(process.env.E2E_REQUIRE);
  }
  const failures = await check(name);
  console.log(
    failures.length ? `✗ ${name}\n  ${failures.join("\n  ")}` : `✓ ${name}`,
  );
  notes.forEach((note) => {
    console.log(`  note: ${note}`);
  });
  return failures.length > 0;
}

if (wanted.length > 1) {
  process.exitCode = (await parallel(wanted)) ? 1 : 0;
} else {
  const target = wanted[0];
  if (target) {
    process.exit((await single(target)) ? 1 : 0);
  }
}
