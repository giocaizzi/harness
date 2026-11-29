// Oh My Pi (omp) for tests/e2e/run.mjs: this checkout installed the documented way (`omp plugin marketplace add`, then
// `omp plugin install`), driven against the scripted localhost model of mock-llm.mjs. Nothing here reaches a real
// provider, credential, collector or speaker: every omp process gets a throwaway HOME, config and agent directory, the
// provider credentials of the caller's environment are dropped, all non-loopback traffic goes to a dead proxy, and the
// player sounds would use (`afplay`) is a recorder on PATH, so a clip is counted, never heard.
//
// Besides the checks every harness gets (run.mjs), `native` proves what only a native host can show, each from the
// host's own events and the model's own requests: the guard's denials on `bash` and on the same tool called from
// `eval`, the boundary of plain eval `sh()`, a protected multi-path edit, a native skill read, the main turn's
// `session_stop` continuation; hud's `setStatus` footer, the task tool's progress rows and the display-only reply
// renderer (in a PTY this process owns, so no terminal control sequence reaches the caller's terminal); sounds' one
// completion dispatch per run, and none for a run that continues, awaits async work or is aborted.
import {
  spawn,
  type ChildProcess,
  type ChildProcessByStdio,
} from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, delimiter, join, relative } from "node:path";
import type { Readable, Writable } from "node:stream";
import { pathToFileURL } from "node:url";

/** The omp release these proofs were written against; another one is reported, not refused. */
export const OMP_VERSION = "19.2.1";

const MODEL = "mock/mock";
const DEADLINE_MS = 30_000;
const POSIX = process.platform !== "win32";
// sounds plays through `afplay`, which only macOS has: elsewhere the recorder must see nothing.
const PLAYS = process.platform === "darwin";

type Frame = Record<string, unknown>;

export interface OmpMockLog {
  call?: string | null;
  result?: string | null;
  results?: string[];
  prompt: string;
}

export interface OmpMock {
  port: number;
  entries: () => OmpMockLog[];
  stop: () => void;
}

/** What run.mjs lends: the checkout, the caller's environment minus anything that must not leak, `sh` and the mock. */
export interface OmpHost {
  repo: string;
  env: Record<string, string>;
  sh: (
    cmd: string,
    args: string[],
    opts?: { env?: Record<string, string>; allowFail?: boolean },
  ) => { status: number | null; stdout: string; stderr: string };
  mock: (
    command: string,
    root: string,
    extraEnv?: Record<string, string>,
  ) => Promise<OmpMock>;
}

export interface OmpResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

export interface OmpOps {
  install: (home: string) => Record<string, string>;
  run: (
    env: Record<string, string>,
    cwd: string,
    port: number,
    prompt?: string[],
  ) => Promise<OmpResult>;
  rpc: (
    env: Record<string, string>,
    cwd: string,
    port: number,
    prompt?: string,
  ) => Promise<{ stdout: string; stderr: string }>;
}

export interface OmpNative {
  failures: string[];
  notes: string[];
}

const isFrame = (v: unknown): v is Frame =>
  typeof v === "object" && v !== null && !Array.isArray(v);

function dig(value: unknown, ...path: string[]): unknown {
  let cur = value;
  for (const key of path) {
    if (!isFrame(cur)) return undefined;
    cur = cur[key];
  }
  return cur;
}

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

const messageOf = (err: unknown): string =>
  err instanceof Error ? err.message : String(err);

// Output shown in a failure: no control character, and above all no BEL, ever reaches the caller's terminal.
const clean = (text: string): string =>
  text.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "");

const ANSI =
  /\u001b\[[0-?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b[()][0-9A-Za-z]|\u001b[=>]/g;
const plain = (text: string): string =>
  text.replace(ANSI, "").replaceAll("\r", "");

// ---- processes: each in a session of its own (no controlling terminal, so nothing can write to the caller's), all
// ended on every outcome ----

const live = new Set<ChildProcess>();

function signal(child: ChildProcess, sig: NodeJS.Signals): void {
  try {
    if (POSIX && child.pid !== undefined) process.kill(-child.pid, sig);
    else child.kill(sig);
  } catch {
    // already gone
  }
}

process.on("exit", () => {
  live.forEach((child) => {
    signal(child, "SIGKILL");
  });
});

class Proc {
  closed = false;
  code: number | null = null;
  out = "";
  stderr = "";
  readonly child: ChildProcessByStdio<Writable, Readable, Readable>;
  private readonly watchers = new Set<() => void>();

  constructor(
    command: string,
    args: string[],
    env: Record<string, string>,
    cwd: string,
  ) {
    this.child = spawn(command, args, {
      env,
      cwd,
      detached: POSIX,
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    });
    live.add(this.child);
    this.child.stdin.on("error", () => undefined);
    this.child.stdout.setEncoding("utf8");
    this.child.stderr.setEncoding("utf8");
    this.child.stdout.on("data", (chunk: string) => {
      this.onOut(chunk);
      this.notify();
    });
    this.child.stderr.on("data", (chunk: string) => {
      this.stderr += chunk;
    });
    this.child.on("error", (err) => {
      this.stderr += err.message;
      this.end(null);
    });
    this.child.on("close", (code) => {
      this.end(code);
    });
  }

  /** The default keeps the output; a subclass that reads it as it arrives replaces this. */
  protected onOut(chunk: string): void {
    this.out += chunk;
  }

  private end(code: number | null): void {
    if (this.closed) return;
    this.closed = true;
    this.code = code;
    live.delete(this.child);
    this.notify();
  }

  private notify(): void {
    [...this.watchers].forEach((watch) => {
      watch();
    });
  }

  /** Resolves true once `ready()` holds, false when the process ends first or `ms` pass. Re-checked on every output and every 100 ms. */
  until(ready: () => boolean, ms: number): Promise<boolean> {
    return new Promise((resolve) => {
      let done = false;
      const finish = (ok: boolean): void => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        clearInterval(poll);
        this.watchers.delete(check);
        resolve(ok);
      };
      const check = (): void => {
        if (ready()) finish(true);
        else if (this.closed) finish(false);
      };
      const timer = setTimeout(() => {
        finish(false);
      }, ms);
      const poll = setInterval(check, 100);
      this.watchers.add(check);
      check();
    });
  }

  /** Close its stdin (omp's RPC and the PTY host end on it), then term, then kill. */
  async stop(): Promise<void> {
    this.child.stdin.end();
    if (await this.until(() => this.closed, 10_000)) return;
    signal(this.child, "SIGTERM");
    if (await this.until(() => this.closed, 3_000)) return;
    signal(this.child, "SIGKILL");
    await this.until(() => this.closed, 3_000);
  }
}

// ---- environment and fixtures ----

// What a provider, a forge or a cloud would take: never handed to omp.
const CREDENTIAL =
  /(?:API_KEY|_TOKEN|_SECRET|_PASSWORD|_PAT|ACCESS_KEY(?:_ID)?|_CREDENTIALS?)$/i;

/**
 * omp's environment: the caller's, minus credentials and every OMP_/PI_ variable (they would redirect its
 * configuration), on a throwaway HOME with its own config, agent and XDG directories. All non-loopback traffic goes to
 * a dead proxy (the scripted model is on loopback, which omp never proxies) and its broker shuts down when the last
 * client leaves, so no process outlives its home.
 */
export function ompEnv(
  base: Record<string, string>,
  home: string,
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(base)) {
    if (!CREDENTIAL.test(key) && !/^(?:OMP|PI)_/.test(key) && key !== "TMUX")
      env[key] = value;
  }
  return {
    ...env,
    HOME: home,
    USERPROFILE: home,
    PI_CONFIG_DIR: ".omp",
    PI_CODING_AGENT_DIR: join(home, ".omp", "agent"),
    XDG_CONFIG_HOME: join(home, "xdg", "config"),
    XDG_DATA_HOME: join(home, "xdg", "data"),
    XDG_STATE_HOME: join(home, "xdg", "state"),
    XDG_CACHE_HOME: join(home, "xdg", "cache"),
    PI_PROXY: "http://127.0.0.1:9",
    OMP_DAEMON_IDLE_GRACE_MS: "0",
  };
}

const agentDir = (env: Record<string, string>): string =>
  env.PI_CODING_AGENT_DIR ?? "";

// startup: no onboarding or release notes; skills: `/skill:<name>` in RPC; extensionRenderers: the opt-in hud's reply
// renderer needs.
const CONFIG = `startup:
  quiet: true
  setupWizard: false
  changelogMode: hidden
skills:
  enableSkillCommands: true
tools:
  commands: false
extensionRenderers:
  assistantText: true
`;

// The scripted model as a local openai-completions provider at zero cost, with fixed limits.
const modelsYaml = (port: number): string => `providers:
  mock:
    baseUrl: http://127.0.0.1:${String(port)}/v1
    api: openai-completions
    apiKey: mock
    models:
      - id: mock
        name: mock
        reasoning: false
        input: [text]
        cost: {input: 0, output: 0, cacheRead: 0, cacheWrite: 0}
        contextWindow: 128000
        maxTokens: 4096
`;

function writeModels(env: Record<string, string>, port: number): void {
  writeFileSync(join(agentDir(env), "models.yml"), modelsYaml(port));
}

// Anything that would ask a build service about a newer omp asks the scripted model's port, which answers nothing useful.
const runEnv = (
  env: Record<string, string>,
  port: number,
): Record<string, string> => ({
  ...env,
  PI_BUILD_URL: `http://127.0.0.1:${String(port)}`,
});

function pluginNames(repo: string): string[] {
  const plugins = dig(
    JSON.parse(
      readFileSync(join(repo, ".claude-plugin", "marketplace.json"), "utf8"),
    ),
    "plugins",
  );
  return Array.isArray(plugins)
    ? plugins.flatMap((p: unknown) => {
        const name = dig(p, "name");
        return typeof name === "string" ? [name] : [];
      })
    : [];
}

// ---- the two ways omp is driven ----

async function printMode(
  env: Record<string, string>,
  cwd: string,
  args: string[],
): Promise<OmpResult> {
  const proc = new Proc(
    "omp",
    ["-p", "--no-session", "--offline", "--model", MODEL, ...args],
    env,
    cwd,
  );
  proc.child.stdin.end();
  const ended = await proc.until(() => proc.closed, DEADLINE_MS);
  if (!ended) {
    signal(proc.child, "SIGKILL");
    await proc.until(() => proc.closed, 3_000);
  }
  return {
    status: proc.code,
    stdout: clean(proc.out),
    stderr: clean(
      ended ? proc.stderr : `${proc.stderr}\n[killed at the deadline]`,
    ),
  };
}

const DIALOGS = new Set([
  "select",
  "confirm",
  "input",
  "editor",
  "ask",
  "form",
]);

/** `omp --mode rpc`: JSON lines in and out. A dialog nothing here expects is cancelled, so no run waits on a human. */
class Rpc extends Proc {
  readonly frames: Frame[] = [];
  private pending = "";

  constructor(env: Record<string, string>, cwd: string, args: string[] = []) {
    super(
      "omp",
      ["--mode", "rpc", "--no-session", "--offline", "--model", MODEL, ...args],
      env,
      cwd,
    );
  }

  protected override onOut(chunk: string): void {
    this.pending += chunk;
    for (;;) {
      const at = this.pending.indexOf("\n");
      if (at < 0) return;
      const line = this.pending.slice(0, at);
      this.pending = this.pending.slice(at + 1);
      let frame: unknown;
      try {
        frame = JSON.parse(line);
      } catch {
        continue;
      }
      if (!isFrame(frame)) continue;
      this.frames.push(frame);
      if (
        frame.type === "extension_ui_request" &&
        typeof frame.id === "string" &&
        typeof frame.method === "string" &&
        DIALOGS.has(frame.method)
      )
        this.send({
          type: "extension_ui_response",
          id: frame.id,
          cancelled: true,
        });
    }
  }

  send(command: Frame): void {
    this.child.stdin.write(`${JSON.stringify(command)}\n`);
  }

  has(match: (frame: Frame) => boolean, ms = DEADLINE_MS): Promise<boolean> {
    return this.until(() => this.frames.some(match), ms);
  }

  /** One prompt, run until the session has nothing left to do. */
  prompt(message: string): Promise<boolean> {
    this.send({ type: "prompt", message });
    return this.has((f) => f.type === "session_settled");
  }

  tail(): string {
    return clean(
      this.frames
        .slice(-6)
        .map((f) => JSON.stringify(f).slice(0, 240))
        .join("\n"),
    );
  }
}

// node has no PTY. This is the whole of the one the TUI check needs: a pseudo-terminal of a fixed size, the program on its
// slave side in a session of its own, our stdin to its keyboard and its screen to our stdout. The program is killed when
// our stdin closes, so it ends with the runner however the runner ends.
const PTY_HOST = `import fcntl, os, pty, select, signal, struct, sys, termios
cols, rows = int(sys.argv[1]), int(sys.argv[2])
argv = sys.argv[3:]
pid, master = pty.fork()
if pid == 0:
    fcntl.ioctl(0, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, 0, 0))
    os.execvp(argv[0], argv)
out = sys.stdout.buffer
while True:
    ready = select.select([master, 0], [], [])[0]
    if 0 in ready:
        data = os.read(0, 4096)
        if not data:
            os.kill(pid, signal.SIGKILL)
            break
        os.write(master, data)
    if master in ready:
        try:
            data = os.read(master, 65536)
        except OSError:
            data = b""
        if not data:
            break
        out.write(data)
        out.flush()
_, status = os.waitpid(pid, 0)
sys.exit(os.waitstatus_to_exitcode(status))
`;

/** The interactive omp on a 160 x 40 terminal nobody else can see. */
class Tui extends Proc {
  constructor(env: Record<string, string>, cwd: string, args: string[]) {
    super(
      "python3",
      [
        "-c",
        PTY_HOST,
        "160",
        "40",
        "omp",
        "--offline",
        "--model",
        MODEL,
        ...args,
      ],
      { ...env, TERM: "xterm-256color" },
      cwd,
    );
  }

  /** What has been drawn, control sequences removed. */
  screen(): string {
    return plain(this.out);
  }

  type(text: string): void {
    this.child.stdin.write(text);
  }
}

// ---- recorders ----

/** `pip` and `afplay` on PATH that only append what they were called with to a file named by the environment. */
function recorders(root: string): string {
  const bin = join(root, "recorders");
  mkdirSync(bin, { recursive: true });
  const script = (name: string, body: string): void => {
    writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`);
    chmodSync(join(bin, name), 0o755);
  };
  script("pip", 'echo ran >> "$E2E_PIP_LOG"');
  script("afplay", 'echo "$1" >> "$E2E_AFPLAY_LOG"');
  return bin;
}

const withRecorders = (
  env: Record<string, string>,
  bin: string,
  extra: Record<string, string>,
): Record<string, string> => ({
  ...env,
  PATH: `${bin}${delimiter}${env.PATH ?? ""}`,
  ...extra,
});

/** The clips sounds sent to the recorder, by file name; waits for `expected`, then for a stray one. */
async function dispatched(log: string, expected: number): Promise<string[]> {
  const read = (): string[] =>
    existsSync(log)
      ? readFileSync(log, "utf8")
          .split("\n")
          .filter(Boolean)
          .map((line) => basename(line.replaceAll("\\", "/")))
      : [];
  const deadline = Date.now() + 3_000;
  while (read().length < expected && Date.now() < deadline) await sleep(50);
  await sleep(400);
  return read().sort();
}

/** Sounds' claim for one run: `expected` clips where something plays (macOS), nothing elsewhere. */
function expectClips(clips: string[], expected: string[]): string | undefined {
  const want = PLAYS ? expected : [];
  return JSON.stringify(clips) === JSON.stringify(want)
    ? undefined
    : `sounds dispatched ${JSON.stringify(clips)}, expected ${JSON.stringify(want)}`;
}

// ---- the native proofs ----

interface Ctx {
  host: OmpHost;
  root: string;
  env: Record<string, string>;
  cwd: string;
  bin: string;
}

type Case = (c: Ctx) => Promise<string[]>;
type Script = Record<string, unknown[]>;

/** One scripted conversation: a mock that follows `script`, `use` against its port, what `use` returned and the log the mock wrote. */
async function scripted<T>(
  c: Ctx,
  script: Script,
  use: (env: Record<string, string>) => Promise<T>,
  extraEnv: Record<string, string> = {},
): Promise<{ value: T; entries: OmpMockLog[] }> {
  const log = join(c.root, "mock.jsonl");
  rmSync(log, { force: true });
  const m = await c.host.mock("echo hello", c.root, {
    MOCK_SCRIPT: JSON.stringify(script),
  });
  try {
    writeModels(c.env, m.port);
    const value = await use(runEnv({ ...c.env, ...extraEnv }, m.port));
    return { value, entries: m.entries() };
  } finally {
    m.stop();
    rmSync(log, { force: true });
  }
}

const toMain = (entries: OmpMockLog[], marker: string): OmpMockLog[] =>
  entries.filter((e) => e.prompt.includes(marker));
const resultsOf = (entries: OmpMockLog[]): string[] =>
  entries.flatMap((e) => e.results ?? []);
// Every request carries the whole conversation so far: the tool results of a run are those of its last, longest request.
const latestResults = (entries: OmpMockLog[]): string[] =>
  entries.reduce<string[]>(
    (best, e) =>
      (e.results ?? []).length > best.length ? (e.results ?? []) : best,
    [],
  );
const show = (value: unknown): string => JSON.stringify(value).slice(0, 300);

/** One print-mode run of a one-marker script; the main conversation's requests. */
async function printed(
  c: Ctx,
  marker: string,
  steps: unknown[],
  extraEnv: Record<string, string> = {},
): Promise<OmpMockLog[]> {
  const { entries } = await scripted(
    c,
    { [marker]: steps },
    (env) => printMode(env, c.cwd, [marker]),
    extraEnv,
  );
  return toMain(entries, marker);
}

const pipEnv = (c: Ctx, env: Record<string, string>, log: string) =>
  withRecorders(env, c.bin, { E2E_PIP_LOG: log });

async function guardBash(c: Ctx): Promise<string[]> {
  const pip = join(c.root, "pip-bash.log");
  const marker = "e2e-guard-bash";
  const { entries } = await scripted(
    c,
    {
      [marker]: [
        { tool: "bash", args: { command: "pip install fixture" } },
        { text: "after the denial" },
      ],
    },
    (env) => printMode(pipEnv(c, env, pip), c.cwd, [marker]),
  );
  const main = toMain(entries, marker);
  const failures: string[] = [];
  if (existsSync(pip)) failures.push("the recorder ran: pip was not denied");
  if (!main.some((e) => e.call === "bash"))
    failures.push("the model's bash call never reached omp");
  if (!resultsOf(main).some((r) => r.includes("uses uv")))
    failures.push(
      `the denial did not reach the next model request: ${show(resultsOf(main))}`,
    );
  return failures;
}

const EVAL_BASH = `try { await tool.bash({ command: "pip install fixture" }); print("RAN"); } catch (e) { print("THROWN", String(e instanceof Error ? e.message : e)); }`;

async function guardEval(c: Ctx): Promise<string[]> {
  const pip = join(c.root, "pip-eval.log");
  const marker = "e2e-guard-eval";
  const { entries } = await scripted(
    c,
    {
      [marker]: [
        { tool: "eval", args: { language: "js", code: EVAL_BASH } },
        { text: "after the denial" },
      ],
    },
    (env) => printMode(pipEnv(c, env, pip), c.cwd, [marker]),
  );
  const results = resultsOf(toMain(entries, marker));
  const failures: string[] = [];
  if (existsSync(pip))
    failures.push("the recorder ran: eval tool.bash was not denied");
  if (!results.some((r) => r.includes("THROWN") && r.includes("uses uv")))
    failures.push(
      `the denial did not reach the eval cell and the next request: ${show(results)}`,
    );
  if (results.some((r) => r.includes("RAN")))
    failures.push("the eval cell ran the command");
  return failures;
}

// The known boundary: eval's own shell is not the bash tool, so no extension sees a command run through `sh()`. The
// command is the recorder, which only appends a line. When omp makes sh() interceptable this fails: update the docs.
async function guardEvalSh(c: Ctx): Promise<string[]> {
  const pip = join(c.root, "pip-sh.log");
  const marker = "e2e-guard-sh";
  const { entries } = await scripted(
    c,
    {
      [marker]: [
        {
          tool: "eval",
          args: {
            language: "js",
            code: `await sh("pip install fixture"); print("SH-DONE");`,
          },
        },
        { text: "after" },
      ],
    },
    (env) => printMode(pipEnv(c, env, pip), c.cwd, [marker]),
  );
  const ran = existsSync(pip)
    ? readFileSync(pip, "utf8").split("\n").filter(Boolean).length
    : 0;
  const done = resultsOf(toMain(entries, marker)).some((r) =>
    r.includes("SH-DONE"),
  );
  return ran === 1 && done
    ? []
    : [
        `eval sh() ran the recorder ${String(ran)} times (cell finished: ${String(done)}): the documented boundary, sh() is not an intercepted tool call, changed`,
      ];
}

// A registered unattended run: the manifest is trusted by its digest, so no file ownership is needed.
function registered(
  root: string,
  manifestBody: Record<string, unknown> = {
    contract: 3,
    runner: "e2e",
    requires: ["protected-paths", "events"],
  },
  extra: Record<string, string> = {},
): Record<string, string> {
  const manifest = join(root, "run-manifest.json");
  const body = JSON.stringify(manifestBody);
  writeFileSync(manifest, body);
  return {
    AGENT_RUN_ID: "e2e-omp-run",
    AGENT_RUN_MODE: "unattended",
    AGENT_RUN_MANIFEST: manifest,
    AGENT_RUN_MANIFEST_SHA256: createHash("sha256").update(body).digest("hex"),
    AGENT_RUN_EVENTS_FILE: join(root, "run-events.jsonl"),
    ...extra,
  };
}

// One edit naming two files by their hashline headers, the second under the protected `.github`: every header is checked.
async function guardEdit(c: Ctx): Promise<string[]> {
  const marker = "e2e-guard-edit";
  const run = registered(c.root);
  const main = await printed(
    c,
    marker,
    [
      {
        tool: "edit",
        args: {
          input: "[src/ok.ts#A1B2]\n+x\n[.github/workflows/ci.yml#C3D4]\n+y\n",
        },
      },
      { text: "after" },
    ],
    run,
  );
  const failures: string[] = [];
  const results = resultsOf(main);
  if (
    !results.some(
      (r) =>
        r.includes("protected path") && r.includes(".github/workflows/ci.yml"),
    )
  )
    failures.push(
      `the second file's protected path was not named in the denial: ${show(results)}`,
    );
  if (
    existsSync(join(c.cwd, "src", "ok.ts")) ||
    existsSync(join(c.cwd, ".github"))
  )
    failures.push("the edit touched a file");
  const events = run.AGENT_RUN_EVENTS_FILE ?? "";
  if (
    !existsSync(events) ||
    !readFileSync(events, "utf8").includes('"rule":"protected-path"')
  )
    failures.push("the run's events file has no protected-path decision");
  return failures;
}

const PROTECTED = ".github/workflows/ci.yml";

// One edit mode (PI_EDIT_VARIANT) and a list of attempts on a protected path, each spelled differently; every one must be
// denied before the host touches the file, and the file must not appear.
async function protectedAttempts(
  c: Ctx,
  marker: string,
  variant: string | undefined,
  calls: { tool: string; args: Record<string, unknown> }[],
  existing?: string,
): Promise<string[]> {
  const file = join(c.cwd, PROTECTED);
  if (existing !== undefined) {
    mkdirSync(join(c.cwd, ".github", "workflows"), { recursive: true });
    writeFileSync(file, existing);
  }
  try {
    const run = registered(c.root);
    const main = await printed(
      c,
      marker,
      [...calls, { text: "after" }],
      variant ? { ...run, PI_EDIT_VARIANT: variant } : run,
    );
    const failures: string[] = [];
    const results = latestResults(main);
    const denied = results.filter((r) => r.includes("protected path")).length;
    if (results.length !== calls.length || denied !== calls.length)
      failures.push(
        `${String(denied)} of ${String(calls.length)} attempts were denied as protected (${String(results.length)} results); not denied: ${show(
          calls.flatMap((call, i) =>
            results[i]?.includes("protected path")
              ? []
              : [
                  {
                    call: JSON.stringify(call.args).slice(0, 160),
                    result: (results[i] ?? "").slice(0, 160),
                  },
                ],
          ),
        )}`,
      );
    if (existing === undefined && existsSync(join(c.cwd, ".github")))
      failures.push("an attempt created or changed a protected file");
    if (existing !== undefined && readFileSync(file, "utf8") !== existing)
      failures.push("an attempt changed the protected file");
    return failures;
  } finally {
    if (existing !== undefined)
      rmSync(join(c.cwd, ".github"), { recursive: true, force: true });
  }
}

const edit = (args: Record<string, unknown>) => ({ tool: "edit", args });
const ALIASES = [
  `./${PROTECTED}`,
  `src/../${PROTECTED}`,
  `${PROTECTED}/../ci.yml`,
];

// Registered runs protect `.github` in every edit mode the host has and under every spelling of the path.
async function guardEditModes(c: Ctx): Promise<string[]> {
  const failures: string[] = [];
  const modes: [string, string | undefined, Parameters<typeof edit>[0][]][] = [
    [
      "hashline aliases",
      undefined,
      [...ALIASES, join(c.cwd, PROTECTED)].map((p) => ({
        input: `[${p}#A1B2]\n+x\n`,
      })),
    ],
    [
      "replace",
      "replace",
      [PROTECTED, ...ALIASES, join(c.cwd, PROTECTED)].map((path) => ({
        path,
        old_string: "a",
        new_string: "b",
      })),
    ],
    [
      "patch",
      "patch",
      [PROTECTED, ...ALIASES, join(c.cwd, PROTECTED)].map((path) => ({
        path,
        edits: [{ op: "create", diff: "x" }],
      })),
    ],
    [
      "apply_patch",
      "apply_patch",
      [
        `*** Begin Patch\n*** Add File: ${PROTECTED}\n+x\n*** End Patch`,
        `*** Begin Patch\n*** Update File: src/ok.ts\n*** Move to: ./${PROTECTED}\n*** End Patch`,
        `*** Begin Patch\n*** Add File: src/ok.ts\n+x\n*** Delete File: ${ALIASES[1] ?? ""}\n*** End Patch`,
      ].map((input) => ({ input })),
    ],
    [
      "sloppy",
      "sloppy",
      [PROTECTED, ...ALIASES].map((p) => ({
        input: `*** Edit File: ${p}\n*** Find\na\n*** Replace\nb\n`,
      })),
    ],
  ];
  for (const [name, variant, calls] of modes)
    failures.push(
      ...(
        await protectedAttempts(
          c,
          `e2e-guard-mode-${name.replace(/\W+/g, "-")}`,
          variant,
          calls.map(edit),
        )
      ).map((f) => `${name}: ${f}`),
    );
  return failures;
}

// The host's own path normalizations on a write: a leading `~` (the fixture's home, reached from the project by `..`),
// `@` before an absolute or `~` path, a `file://` URL and a leading `:`. Each must name the protected file to the guard.
async function guardWriteAliases(c: Ctx): Promise<string[]> {
  const abs = join(c.cwd, PROTECTED);
  const home = c.env.HOME ?? "";
  const tilde = `~/${relative(home, c.cwd).replaceAll("\\", "/")}/${PROTECTED}`;
  const aliases = [
    tilde,
    `@${abs}`,
    `@${tilde}`,
    pathToFileURL(abs).href,
    `:${abs}`,
  ];
  const failures = await protectedAttempts(
    c,
    "e2e-guard-write-aliases",
    undefined,
    aliases.map((path) => ({ tool: "write", args: { path, content: "x" } })),
  );
  // a leading `:` before a relative path is no alias in 19.2.1: the host writes a file literally named `:.github/...`
  // (not under `.github`, so not protected); only `:` before an absolute path is normalized, and that one is denied above
  rmSync(join(c.cwd, ":.github"), { recursive: true, force: true });
  const strays = [abs, join(home, "..", "..", PROTECTED)].filter(existsSync);
  if (strays.length > 0) failures.push(`a write landed: ${show(strays)}`);
  return failures;
}

// Direct tool exposure keeps staged actions inside the native tool wrapper. A pending preview on a non-protected
// file makes resolve an actual write attempt, not a missing-tool error; the guard cannot name all its destinations.
// A conflict:// write has the same incomplete-target restriction.
async function guardUnknownWriteTargets(c: Ctx): Promise<string[]> {
  const file = join(c.cwd, "src", "ok.ts");
  mkdirSync(join(c.cwd, "src"), { recursive: true });
  writeFileSync(file, "name;\n");
  try {
    const main = await printed(
      c,
      "e2e-guard-unresolved-writes",
      [
        {
          tool: "ast_edit",
          args: { ops: [{ pat: "name", out: "title" }], paths: ["src/ok.ts"] },
        },
        {
          tool: "resolve",
          args: { reason: "Apply the staged fixture change" },
        },
        {
          tool: "reject",
          args: { reason: "Discard the denied staged fixture change" },
        },
        { tool: "write", args: { path: "conflict://1", content: "@ours" } },
        { text: "after" },
      ],
      registered(c.root),
    );
    const results = latestResults(main);
    const failures: string[] = [];
    if (!results[0]?.includes("Staged as a proposal"))
      failures.push(`the fixture staged no preview: ${show(results[0])}`);
    for (const [i, what] of [
      [1, "resolve"],
      [3, "a conflict:// write"],
    ] as const)
      if (!results[i]?.includes("cannot all be named before it runs"))
        failures.push(`${what} was not denied: ${show(results[i])}`);
    if (readFileSync(file, "utf8") !== "name;\n")
      failures.push("the staged change was applied");
    return failures;
  } finally {
    rmSync(join(c.cwd, "src"), { recursive: true, force: true });
  }
}

// ast_edit names its targets as globs: a glob that reaches a protected file is denied before anything is staged.
async function guardAstEdit(c: Ctx): Promise<string[]> {
  const file = join(c.cwd, PROTECTED);
  mkdirSync(join(c.cwd, ".github", "workflows"), { recursive: true });
  writeFileSync(file, "name: ci\n");
  try {
    const run = registered(c.root);
    const calls = [
      ".github/**/*.yml",
      ".github",
      "**/*.yml",
      "./.github/*/ci.yml",
    ].map((glob) => ({
      tool: "ast_edit",
      args: { ops: [{ pat: "name", out: "title" }], paths: [glob] },
    }));
    const main = await printed(
      c,
      "e2e-guard-ast",
      [...calls, { text: "after" }],
      run,
    );
    const results = latestResults(main);
    const failures: string[] = [];
    const denied = results.filter((r) => r.includes("protected path")).length;
    if (results.length !== calls.length || denied !== calls.length)
      failures.push(
        `${String(denied)} of ${String(calls.length)} ast_edit globs were denied as protected: ${show(results)}`,
      );
    if (readFileSync(file, "utf8") !== "name: ci\n")
      failures.push("ast_edit changed the protected file");
    return failures;
  } finally {
    rmSync(join(c.cwd, ".github"), { recursive: true, force: true });
  }
}

// An unattended run with no valid result.json is not let finish: the host caps an advisory continue at 8, so the guard
// blocks the stop outright and keeps blocking past the cap, until the model has written a valid result. The scripted
// model answers twelve times without one, then writes it and answers once more.
async function guardResultGate(c: Ctx): Promise<string[]> {
  const marker = "e2e-guard-result";
  const result = JSON.stringify({
    run_id: "e2e-omp-run",
    ticket: "acme/app#12",
    end_state: "done",
  });
  const run = registered(
    c.root,
    {
      contract: 3,
      runner: "e2e",
      requires: ["result-gate"],
      result: { file: ".acme/runs/{ticket_number}/result.json" },
    },
    { AGENT_RUN_TICKET: "acme/app#12" },
  );
  const idle = Array.from({ length: 12 }, (_, i) => ({
    text: `no result yet ${String(i)}`,
  }));
  const { value: rpc, entries } = await scripted(
    c,
    {
      [marker]: [
        ...idle,
        {
          tool: "bash",
          args: {
            command: `mkdir -p .acme/runs/12 && printf '%s' '${result}' > .acme/runs/12/result.json`,
          },
        },
        { text: "result written" },
      ],
    },
    async (env) => {
      const session = new Rpc(env, c.cwd, ["--no-ui"]);
      try {
        await session.prompt(marker);
      } finally {
        await session.stop();
      }
      return session;
    },
    run,
  );
  const target = join(c.cwd, ".acme", "runs", "12", "result.json");
  const written = existsSync(target) && readFileSync(target, "utf8") === result;
  rmSync(join(c.cwd, ".acme"), { recursive: true, force: true });
  const failures: string[] = [];
  const held = rpc.frames.filter(
    (f) =>
      continued(f) &&
      String(dig(f, "message", "content")).includes("Run result gate"),
  ).length;
  if (held < 12)
    failures.push(
      `the stop was held ${String(held)} times, not past the host's cap of 8 up to the 12 model answers\n${rpc.tail()}`,
    );
  // the last request is the one that answers after the result was written: it carries the write's own result
  const asked = latestResults(toMain(entries, marker));
  if (asked.length !== 1 || /not found|denied|error/i.test(asked[0] ?? ""))
    failures.push(`the result write did not run: ${show(asked)}`);
  if (!written) failures.push("no valid result.json was written");
  if (!rpc.frames.some((f) => f.type === "session_settled"))
    failures.push(`the session never settled\n${rpc.tail()}`);
  const last = endsOf(rpc).length;
  if (last < 13)
    failures.push(`only ${String(last)} agent_end events: the run ended early`);
  return failures;
}

// Loading a skill through `skill://` is recorded as loading it: the heavy-test hint that asks for it stops.
async function guardSkill(c: Ctx): Promise<string[]> {
  const heavy = {
    tool: "bash",
    args: { command: "scripts/heavy.sh pytest -q" },
  };
  const failures: string[] = [];
  const without = await printed(c, "e2e-skill-none", [
    heavy,
    { text: "after" },
  ]);
  if (!without.some((e) => e.prompt.includes("Skill hint (")))
    failures.push("control: a pytest run without the skill got no skill hint");
  const read = await printed(c, "e2e-skill-read", [
    { tool: "read", args: { path: "skill://python-testing" } },
    heavy,
    { text: "after" },
  ]);
  if (!resultsOf(read).some((r) => r.startsWith("[Skill file:")))
    failures.push(
      `skill://python-testing was not read: ${show(resultsOf(read))}`,
    );
  if (read.some((e) => e.prompt.includes("Skill hint (")))
    failures.push(
      "the skill read through skill:// was not recorded: the hint still came",
    );
  return failures;
}

// ---- the main turn's session_stop ----

interface Turn {
  rpc: Rpc;
  entries: OmpMockLog[];
  clips: string[];
}

const endsOf = (rpc: Rpc): Frame[] =>
  rpc.frames.filter((f) => f.type === "agent_end");
const continued = (f: Frame): boolean =>
  dig(f, "message", "customType") === "session-stop-continuation";

async function stopCase(c: Ctx): Promise<string[]> {
  // the host UI on where a bell cannot reach the caller (no controlling terminal), off elsewhere
  const ui = POSIX;
  const failures: string[] = [];
  const dirs = {
    failing: join(c.root, "stop-failing"),
    passing: join(c.root, "stop-passing"),
  };
  for (const [dir, command] of [
    [dirs.failing, "@echo e2e-check-failed; exit 1"],
    [dirs.passing, "@echo e2e-check-ok"],
  ] as const) {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "Makefile"), `check:\n\t${command}\n`);
  }
  const turn = async (marker: string, cwd: string): Promise<Turn> => {
    const log = join(c.root, `afplay-${marker}.log`);
    rmSync(log, { force: true });
    const { value, entries } = await scripted(
      c,
      { [marker]: [{ text: "first" }, { text: "second" }, { text: "third" }] },
      async (env) => {
        const rpc = new Rpc(
          ui ? withRecorders(env, c.bin, { E2E_AFPLAY_LOG: log }) : env,
          cwd,
          ui ? [] : ["--no-ui"],
        );
        try {
          await rpc.prompt(marker);
        } finally {
          await rpc.stop();
        }
        return rpc;
      },
      { GUARD_STOP_CHECK: "force" },
    );
    const clips = ui ? await dispatched(log, PLAYS ? 1 : 0) : [];
    return { rpc: value, entries: toMain(entries, marker), clips };
  };
  const failed = await turn("e2e-stop-fail", dirs.failing);
  const carried = failed.rpc.frames.find(
    (f) =>
      continued(f) &&
      String(dig(f, "message", "content")).includes("e2e-check-failed"),
  );
  if (!carried)
    failures.push(
      `no session-stop-continuation message carrying the failed check\n${failed.rpc.tail()}`,
    );
  const ends = endsOf(failed.rpc).length;
  if (ends !== 2)
    failures.push(
      `${String(ends)} agent_end events, not 2 (the run, then its continuation)`,
    );
  if (!failed.entries.some((e) => e.prompt.includes("e2e-check-failed")))
    failures.push("the failed check never reached a model request");
  const passed = await turn("e2e-stop-pass", dirs.passing);
  if (endsOf(passed.rpc).length !== 1 || passed.rpc.frames.some(continued))
    failures.push("control: a passing check still continued the run");
  if (ui) {
    const clips = expectClips(failed.clips, ["done.wav"]);
    if (clips) failures.push(`a run that continued: ${clips}`);
  }
  return failures;
}

// ---- hud and sounds over RPC ----

const TASK = {
  context: "e2e fixture",
  tasks: [
    {
      agent: "e2e-probe",
      name: "ProbeOne",
      task: "e2e-child go",
      solutionSpace: "one fix: none, scripted",
    },
  ],
};

const statuses = (frames: Frame[]): string[] =>
  frames.flatMap((f) =>
    f.type === "extension_ui_request" &&
    f.method === "setStatus" &&
    f.statusKey === "hud" &&
    typeof f.statusText === "string"
      ? [f.statusText]
      : [],
  );

// Every AgentProgress row of the task tool's details, as the host sent it.
const progressRows = (frames: Frame[]): Frame[] =>
  frames.flatMap((f) => {
    if (f.toolName !== "task") return [];
    const details =
      f.type === "tool_execution_update"
        ? dig(f, "partialResult", "details")
        : f.type === "tool_execution_end"
          ? dig(f, "result", "details")
          : undefined;
    const rows = dig(details, "progress");
    return Array.isArray(rows) ? rows.filter(isFrame) : [];
  });

/** One scripted RPC run with the host UI on and sounds' recorder: the session, once settled, and what the recorder saw. */
async function uiRun(
  c: Ctx,
  script: Script,
  drive: (rpc: Rpc) => Promise<string[]>,
  expected: number,
): Promise<{ rpc: Rpc; clips: string[]; failures: string[] }> {
  const log = join(c.root, `afplay-${Object.keys(script).join("-")}.log`);
  rmSync(log, { force: true });
  const { value } = await scripted(c, script, async (env) => {
    const rpc = new Rpc(
      withRecorders(env, c.bin, { E2E_AFPLAY_LOG: log }),
      c.cwd,
    );
    try {
      return { rpc, failures: await drive(rpc) };
    } finally {
      await rpc.stop();
    }
  });
  return { ...value, clips: await dispatched(log, PLAYS ? expected : 0) };
}

// A task spawn: hud's footer follows the child through the task tool's progress rows, and the main run ends twice, once
// awaiting the child's async work and once for good.
async function taskCase(c: Ctx): Promise<string[]> {
  const { rpc, clips, failures } = await uiRun(
    c,
    {
      "e2e-task": [{ tool: "task", args: TASK }, { text: "main reply" }],
      "e2e-child": [{ text: "child reply" }],
    },
    async (session) =>
      (await session.prompt("e2e-task go"))
        ? []
        : [`the session never settled\n${session.tail()}`],
    2,
  );
  const status = statuses(rpc.frames);
  if (!status.some((t) => /\[[^\]]*mock\]/.test(t)))
    failures.push(
      `no extension_ui_request setStatus with key hud naming the model: ${show(status.slice(0, 2))}`,
    );
  const rows = progressRows(rpc.frames);
  const running = rows.find(
    (r) =>
      r.status === "running" &&
      r.resolvedModelIdentity === "mock/mock" &&
      r.resolvedThinkingLevel === "off",
  );
  if (
    running?.agent !== "e2e-probe" ||
    typeof running.index !== "number" ||
    typeof running.id !== "string"
  )
    failures.push(
      `no running AgentProgress row with index, id, agent, resolvedModelIdentity and resolvedThinkingLevel: ${show(rows.slice(0, 2))}`,
    );
  if (!rows.some((r) => r.status === "completed"))
    failures.push("the task tool never reported its child completed");
  // The fixture agent names its model by pattern (`mock/mo*`): the footer shows what ran, never what was asked for.
  if (!status.some((t) => t.includes("e2e-probe · mock/mock · off")))
    failures.push(
      `the footer never showed the running child with its observed model and effort: ${show(status.slice(-2))}`,
    );
  if (status.some((t) => t.includes("mo*")))
    failures.push("the footer showed a model selector pattern");
  const ends = endsOf(rpc);
  if (ends.length < 2 || ends[0]?.awaitingAsyncWork !== true)
    failures.push(
      `expected the first agent_end to await async work and a later one to end the run, saw ${show(ends.map((e) => e.awaitingAsyncWork ?? null))}`,
    );
  const sounds = expectClips(clips, ["done.wav", "tick.wav"]);
  if (sounds) failures.push(`a run that awaited async work: ${sounds}`);
  return failures;
}

async function terminalCase(c: Ctx): Promise<string[]> {
  const { rpc, clips, failures } = await uiRun(
    c,
    { "e2e-terminal": [{ text: "finished" }] },
    async (session) =>
      (await session.prompt("e2e-terminal go"))
        ? []
        : [`the session never settled\n${session.tail()}`],
    1,
  );
  const ends = endsOf(rpc).length;
  if (ends !== 1) failures.push(`${String(ends)} agent_end events, not 1`);
  const sounds = expectClips(clips, ["done.wav"]);
  if (sounds) failures.push(`a terminal run: ${sounds}`);
  return failures;
}

async function abortCase(c: Ctx): Promise<string[]> {
  const { rpc, clips, failures } = await uiRun(
    c,
    { "e2e-abort": [{ hang: true }] },
    async (session) => {
      session.send({ type: "prompt", message: "e2e-abort go" });
      if (
        !(await session.has(
          (f) => dig(f, "assistantMessageEvent", "type") === "text_delta",
        ))
      )
        return [`the reply never started streaming\n${session.tail()}`];
      session.send({ type: "abort" });
      return (await session.has((f) => f.type === "session_settled"))
        ? []
        : [`the aborted run never settled\n${session.tail()}`];
    },
    0,
  );
  const result = rpc.frames.find((f) => f.type === "prompt_result");
  if (result?.status !== "aborted")
    failures.push(
      `prompt_result was ${show(result?.status ?? null)}, not "aborted"`,
    );
  if (clips.length > 0)
    failures.push(`an aborted run dispatched ${show(clips)}`);
  return failures;
}

// ---- hud in a terminal ----

// Split so no secret scanner reads the fixture as a credential.
const SECRET = ["ghp_", "abcdefghijklmnopqrstuvwxyz", "0123456789"].join("");
const MASKED = "ghp_••••••••";
const ISSUE = "https://github.com/giocaizzi/harness/issues/12";

// The reply drawn by the renderer is masked and linked while the stored session and the next provider request keep what
// the model wrote. The terminal is a PTY of ours: whatever omp writes to it, bells included, stays in `output`.
async function tuiRun(
  c: Ctx,
  sessions: string,
  failures: string[],
): Promise<{ screen: string; entries: OmpMockLog[] }> {
  const log = join(c.root, "mock.jsonl");
  const reached = (text: string): boolean =>
    existsSync(log) && readFileSync(log, "utf8").includes(text);
  const { value, entries } = await scripted(
    c,
    {
      "e2e-tui": [
        // streamed: 10 characters of the token reach the host, and its renderer draws that frame, before the rest do
        {
          chunks: [
            `Key ${SECRET.slice(0, 14)}`,
            `${SECRET.slice(14)} and ${ISSUE} end`,
          ],
          gapMs: 1500,
        },
        { text: "second reply" },
      ],
    },
    async (env) => {
      const tui = new Tui(env, c.cwd, ["--session-dir", sessions]);
      // a key typed before the editor is ready is lost: press enter again until the model has the prompt
      const submit = async (text: string): Promise<boolean> => {
        tui.type(text);
        await sleep(300);
        for (let attempt = 0; attempt < 4; attempt++) {
          tui.type("\r");
          if (await tui.until(() => reached(text), 6_000)) return true;
        }
        return false;
      };
      try {
        if (!(await tui.until(() => /ctx:\d+%/.test(tui.screen()), 20_000)))
          failures.push("the interface never drew its footer");
        else if (!(await submit("e2e-tui one")))
          failures.push("the first prompt never reached the model");
        else if (
          !(await tui.until(() => tui.screen().includes("Key ghp_"), 20_000)) ||
          tui.screen().includes("issues/12) end")
        )
          failures.push(
            "no frame was drawn while the reply was still streaming",
          );
        else if (
          !(await tui.until(
            () => tui.screen().includes("issues/12) end"),
            20_000,
          ))
        )
          failures.push("the reply was never drawn");
        else {
          if (!(await submit("e2e-tui two")))
            failures.push("the second prompt never reached the model");
          await sleep(500);
        }
        tui.type("/exit\r");
        if (!(await tui.until(() => tui.closed, 10_000)))
          failures.push("the interface did not exit on /exit");
      } finally {
        await tui.stop();
      }
      return tui.screen();
    },
  );
  return { screen: value, entries };
}

async function tuiCase(c: Ctx): Promise<string[]> {
  const failures: string[] = [];
  const sessions = join(c.root, "tui-sessions");
  const hudJson = join(agentDir(c.env), "hud.json");
  writeFileSync(hudJson, JSON.stringify({ hyperlinks: true }));
  try {
    const { screen, entries } = await tuiRun(c, sessions, failures);
    if (!/\[[^\]\n]*ctx:\d+%\] \[[^\]\n]*mock\]/.test(screen))
      failures.push("the screen has no hud footer (context and model)");
    // no frame, the streaming one included, shows any of the token past its prefix
    if (screen.includes(SECRET.slice(4, 14)))
      failures.push("a frame drew the token's characters as streamed");
    if (screen.includes(SECRET))
      failures.push("the screen drew the secret as the model wrote it");
    if (!screen.includes(MASKED))
      failures.push("the screen did not mask the secret");
    if (!screen.includes(`giocaizzi/harness#12 (${ISSUE})`))
      failures.push("the screen did not link the issue URL");
    const stored = existsSync(sessions)
      ? readdirSync(sessions)
          .filter((f) => f.endsWith(".jsonl") && !f.startsWith("."))
          .map((f) => readFileSync(join(sessions, f), "utf8"))
          .join("\n")
      : "";
    if (!stored.includes(SECRET) || stored.includes(MASKED))
      failures.push(
        "the stored session is not the reply as the model wrote it",
      );
    if (
      !entries.some(
        (e) => e.prompt.includes("e2e-tui two") && e.prompt.includes(SECRET),
      )
    )
      failures.push("the next model request did not carry the original reply");
    if (entries.some((e) => e.prompt.includes(MASKED)))
      failures.push("a model request carried the masked reply");
  } finally {
    rmSync(hudJson, { force: true });
  }
  return failures;
}

// ---- entry points ----

async function caseList(
  c: Ctx,
  cases: readonly (readonly [string, Case])[],
): Promise<string[]> {
  const failures: string[] = [];
  for (const [name, run] of cases) {
    try {
      failures.push(...(await run(c)).map((f) => `${name}: ${f}`));
    } catch (err: unknown) {
      failures.push(`${name}: ${clean(messageOf(err))}`);
    }
  }
  return failures;
}

// The project the native proofs run in: a git repository (the protected-path floor is repo-relative) with a uv lock
// (the guard's pip rule), a script for the heavy-command hint and a fixture agent that names its model by pattern.
function prepareProject(host: OmpHost, cwd: string): void {
  host.sh("git", ["init", "-q", cwd]);
  mkdirSync(join(cwd, "scripts"), { recursive: true });
  writeFileSync(join(cwd, "scripts", "heavy.sh"), "#!/bin/sh\necho heavy-ok\n");
  chmodSync(join(cwd, "scripts", "heavy.sh"), 0o755);
  mkdirSync(join(cwd, ".omp", "agents"), { recursive: true });
  writeFileSync(
    join(cwd, ".omp", "agents", "e2e-probe.md"),
    "---\nname: e2e-probe\ndescription: Scripted fixture child for the end-to-end smoke test.\nmodel: mock/mo*\nthinking-level: off\n---\nAnswer in one short line.\n",
  );
}

export function createOmp(host: OmpHost): {
  ops: OmpOps;
  available: () => boolean;
  native: (
    root: string,
    env: Record<string, string>,
    cwd: string,
  ) => Promise<OmpNative>;
} {
  // `omp --version` on a home of its own: nothing of the caller's is read or written.
  const version = (): { ok: boolean; text: string } => {
    const home = mkdtempSync(join(tmpdir(), "harness-e2e-omp-probe-"));
    try {
      const r = host.sh("omp", ["--version"], {
        env: ompEnv(host.env, home),
        allowFail: true,
      });
      return { ok: r.status === 0, text: r.stdout.trim() };
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  };

  const ops: OmpOps = {
    install(home: string): Record<string, string> {
      mkdirSync(home, { recursive: true });
      const env = ompEnv(host.env, home);
      mkdirSync(agentDir(env), { recursive: true });
      writeFileSync(join(agentDir(env), "config.yml"), CONFIG);
      host.sh("omp", ["plugin", "marketplace", "add", host.repo], { env });
      for (const name of pluginNames(host.repo))
        host.sh("omp", ["plugin", "install", `${name}@giocaizzi-harness`], {
          env,
        });
      return env;
    },
    run(env, cwd, port, prompt = ["run the command"]) {
      writeModels(env, port);
      return printMode(runEnv(env, port), cwd, prompt);
    },
    async rpc(env, cwd, port, prompt = "run the command") {
      writeModels(env, port);
      const rpc = new Rpc(runEnv(env, port), cwd, ["--no-ui"]);
      try {
        await rpc.prompt(prompt);
      } finally {
        await rpc.stop();
      }
      return {
        stdout: clean(rpc.frames.map((f) => JSON.stringify(f)).join("\n")),
        stderr: clean(rpc.stderr),
      };
    },
  };

  return {
    ops,
    available: () => version().ok,
    async native(root, env, cwd): Promise<OmpNative> {
      const notes: string[] = [];
      const found = /\d+\.\d+\.\d+/.exec(version().text)?.[0];
      if (found !== OMP_VERSION)
        notes.push(
          `omp ${found ?? "unknown"} found; these proofs were written against ${OMP_VERSION}`,
        );
      if (!POSIX)
        notes.push(
          "win32: the fixtures that need a POSIX shell (the pip and afplay recorders, heavy.sh), the PTY and every run with the host UI on are not run; Linux and macOS run them",
        );
      else if (!PLAYS)
        notes.push(
          "sounds: afplay exists on macOS only, so here the recorder must see no dispatch; the one completion per run is asserted on macOS",
        );
      notes.push(
        "sounds: a dispatch to a recorder on PATH is asserted, not audibility",
      );
      prepareProject(host, cwd);
      const c: Ctx = { host, root, env, cwd, bin: recorders(root) };
      const failures = await caseList(c, [
        ...(POSIX
          ? ([
              ["guard bash", guardBash],
              ["guard eval tool.bash", guardEval],
              ["guard eval sh()", guardEvalSh],
              ["guard skill read", guardSkill],
            ] as const)
          : []),
        ["guard protected multi-path edit", guardEdit],
        ["guard protected edit modes and path aliases", guardEditModes],
        ["guard protected write path aliases", guardWriteAliases],
        ["guard unresolved write targets", guardUnknownWriteTargets],
        ["guard protected ast_edit globs", guardAstEdit],
        ["guard result gate past the host cap", guardResultGate],
        ["stop", stopCase],
        ...(POSIX
          ? ([
              ["task", taskCase],
              ["terminal", terminalCase],
              ["abort", abortCase],
              ["hud tui", tuiCase],
            ] as const)
          : []),
      ]);
      return { failures, notes };
    },
  };
}
