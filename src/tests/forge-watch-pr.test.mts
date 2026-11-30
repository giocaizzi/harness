// Tests for `forge-watch.mjs --pr` (plugins/dev-tools/skills/land/scripts/forge-watch.mjs) against a scripted `gh`
// on PATH (`gh` as an sh wrapper, `gh.cmd` on Windows): every way a PR wait ends, the listen between polls, a hung
// gh killed with its children, and bad arguments. Each test spawns its own gh shim and temp dir, so they run
// concurrently (`CONCURRENCY`).
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(
  new URL(
    "../plugins/dev-tools/skills/land/scripts/forge-watch.mjs",
    import.meta.url,
  ),
);

// The shim: each `gh pr view` takes the next step (the last one repeats); `gh pr checks` answers from the same step.
// A step is { view: {state, mergeStateStatus} | 'error' | 'hang' | 'stubborn', checks?: [{name, bucket, link}] | 'hang' | 'stubborn',
// delay?: ms before answering, event?: 'unsupported' | ms }; no checks means none reported, 'stubborn' hangs and ignores SIGTERM.
// `gh event listen` answers from the step of the latest view: 'unsupported' is a status line, then an unknown-command error, a number prints one
// event after that many ms, and none waits its --timeout and exits 8. The view answer carries the PR's url (only the view: `gh pr checks` answers an array).
// `--jq` goes through jq, as gh would apply it. Each call appends its pid to <steps>.pids.
const shim = `
import { readFileSync, writeFileSync, appendFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
const [, , cmd, sub, ...rest] = process.argv
const steps = JSON.parse(readFileSync(process.env.SHIM_STEPS, 'utf8'))
const counter = process.env.SHIM_STEPS + '.n'
let n = 0
try { n = Number(readFileSync(counter, 'utf8')) } catch {}
appendFileSync(process.env.SHIM_STEPS + '.log', (cmd === 'event' ? 'listen ' + rest.join(' ') : sub) + '\\n')
appendFileSync(process.env.SHIM_STEPS + '.pids', process.pid + '\\n')
if (sub === 'view') writeFileSync(counter, String(++n))
const step = steps[Math.min(Math.max(n, 1), steps.length) - 1]
const jq = rest.indexOf('--jq')
const out = (data, code) => {
  let text = JSON.stringify(data)
  if (jq >= 0) text = spawnSync('jq', ['-r', rest[jq + 1]], { input: text, encoding: 'utf8' }).stdout.replace(/\\n$/, '')
  if (text) process.stdout.write(text + '\\n')
  process.exit(code)
}
if (cmd === 'event' && sub === 'listen') {
  if (step.event === 'unsupported') { process.stderr.write('Listening for events.\\n'); process.stderr.write('unknown command "event" for "gh"\\n'); process.exit(1) }
  const secs = Number(rest[rest.indexOf('--timeout') + 1])
  if (typeof step.event === 'number') setTimeout(() => { process.stdout.write('{"type":"com.github.pull_request.state.changed.v1"}\\n'); process.exit(0) }, step.event)
  else setTimeout(() => process.exit(8), secs * 1000)
} else {
if (cmd !== 'pr') process.exit(64)
if (step[sub] === 'stubborn') process.on('SIGTERM', () => {})
if (step[sub] === 'hang' || step[sub] === 'stubborn') setTimeout(() => {}, 60000)
else setTimeout(() => {
if (sub === 'view') {
  if (step.view === 'error') { process.stderr.write('GraphQL: Could not resolve to a PullRequest\\n'); process.exit(1) }
  out({ url: 'https://github.com/acme/app/pull/12', ...step.view }, 0)
}
if (sub === 'checks') {
  if (!step.checks) { process.stderr.write("no checks reported on the 'x' branch\\n"); process.exit(1) }
  const b = step.checks.map((c) => c.bucket)
  out(step.checks, b.includes('fail') || b.includes('cancel') ? 1 : b.includes('pending') ? 8 : 0)
}
process.exit(64)
}, step.delay ?? 0)
}
`;

const bin = mkdtempSync(join(tmpdir(), "forge-watch-pr-bin-"));
writeFileSync(join(bin, "shim.mjs"), shim);
// SHIM_NOEXEC keeps the shell as gh's process, with node as its child, like a wrapper that forks.
writeFileSync(
  join(bin, "gh"),
  `#!/bin/sh\nif [ -n "$SHIM_NOEXEC" ]; then node "$(dirname "$0")/shim.mjs" "$@"; else exec node "$(dirname "$0")/shim.mjs" "$@"; fi\n`,
);
chmodSync(join(bin, "gh"), 0o755);
writeFileSync(join(bin, "gh.cmd"), '@node "%~dp0shim.mjs" %*\r\n');

const win = process.platform === "win32";
// Tests at once per file: most of each one is waiting on a 1-3 s deadline and its 5 s grace, not CPU.
const CONCURRENCY = 4;

interface CheckItem {
  name: string;
  bucket: string;
  link: string;
}

interface ViewState {
  state: string;
  mergeStateStatus: string;
}

interface PrStep {
  view?: ViewState | "error" | "hang" | "stubborn";
  checks?: CheckItem[] | "hang" | "stubborn";
  delay?: number;
  event?: "unsupported" | number;
}

interface RunResult {
  code: number | null;
  out: string;
  err: string;
  file: string;
  calls: string[];
  secs: number;
}

const open = (
  mergeStateStatus = "BLOCKED",
  checks?: CheckItem[] | "hang" | "stubborn",
): PrStep => ({
  view: { state: "OPEN", mergeStateStatus },
  checks,
});

const check = (name: string, bucket: string): CheckItem => ({
  name,
  bucket,
  link: `https://ci.example/${name.replace(/ /g, "-")}`,
});

function setup(
  steps: PrStep[],
  args: string[] = [],
  extraEnv: Record<string, string> = {},
): { file: string; exe: string; argv: string[]; env: NodeJS.ProcessEnv } {
  const dir = mkdtempSync(join(tmpdir(), "forge-watch-pr-"));
  const file = join(dir, "steps.json");
  writeFileSync(file, JSON.stringify(steps));
  const exe = process.execPath;
  const argv = [script, "--pr", "12", ...args];
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    PATH: bin + delimiter + (process.env.PATH ?? ""),
    SHIM_STEPS: file,
    SHIM_NOEXEC: "",
    ...extraEnv,
  };
  return { file, exe, argv, env };
}

const pids = (file: string): number[] =>
  existsSync(file + ".pids")
    ? readFileSync(file + ".pids", "utf8")
        .trim()
        .split(/\s+/)
        .filter(Boolean)
        .map(Number)
    : [];

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e: unknown) {
    return (e as { code?: string }).code === "EPERM";
  }
};

// The gh calls' pids still running a moment after the script ended (a killed orphan needs time to be reaped,
// longer on a loaded runner).
async function survivors(file: string): Promise<number[]> {
  for (let i = 0; i < 50; i++) {
    if (pids(file).filter(alive).length === 0) return [];
    await new Promise((r) => setTimeout(r, 100));
  }
  return pids(file).filter(alive);
}

// Spawns forge-watch --pr with its gh shim and returns the outcome, stderr, stdout and the gh subcommands called.
function run(
  steps: PrStep[],
  args: string[] = ["--interval", "1"],
  extraEnv: Record<string, string> = {},
): Promise<RunResult> {
  const { file, exe, argv, env } = setup(steps, args, extraEnv);
  return new Promise((resolve) => {
    const started = Date.now();
    const child = spawn(exe, argv, { env, timeout: 30000 });
    let out = "";
    let err = "";
    child.stdout.on("data", (d: Buffer) => {
      out += d.toString("utf8");
    });
    child.stderr.on("data", (d: Buffer) => {
      err += d.toString("utf8");
    });
    child.on("close", (code) => {
      const calls = existsSync(file + ".log")
        ? readFileSync(file + ".log", "utf8")
            .trim()
            .split(/\n/)
            .filter(Boolean)
        : [];
      const secs = (Date.now() - started) / 1000;
      resolve({
        code,
        out: out.replace(/\r\n/g, "\n"),
        err,
        file,
        calls,
        secs,
      });
    });
  });
}

void describe("forge-watch --pr", { concurrency: CONCURRENCY }, () => {
  void test(`merged exits 0 after the open polls`, async () => {
    const r = await run([
      open("BLOCKED", [check("check", "pending")]),
      { view: { state: "MERGED", mergeStateStatus: "UNKNOWN" } },
    ]);
    assert.equal(r.code, 0, r.err);
    assert.match(r.out, /PR 12 merged/);
  });

  void test(`closed without merging exits 1`, async () => {
    const r = await run([
      open(),
      { view: { state: "CLOSED", mergeStateStatus: "UNKNOWN" } },
    ]);
    assert.equal(r.code, 1, r.err);
    assert.match(r.out, /closed without merging/);
  });

  void test(`a failed required check exits 3 with its name and link`, async () => {
    const r = await run([
      open("BLOCKED", [
        check("lint", "pass"),
        check("e2e tests", "fail"),
        check("build", "pending"),
      ]),
    ]);
    assert.equal(r.code, 3, r.err);
    assert.match(
      r.out,
      /required check failed\n {2}e2e tests https:\/\/ci\.example\/e2e-tests\n$/,
    );
  });

  void test(`a cancelled required check exits 3`, async () => {
    const r = await run([open("BLOCKED", [check("check", "cancel")])]);
    assert.equal(r.code, 3, r.err);
    assert.match(r.out, /check https:\/\/ci\.example\/check/);
  });

  void test(`BEHIND and DIRTY exit 4`, async () => {
    const behind = await run([open("BEHIND", [check("check", "pass")])]);
    assert.equal(behind.code, 4, behind.err);
    assert.match(behind.out, /behind its base/);
    const dirty = await run([open("DIRTY")]);
    assert.equal(dirty.code, 4, dirty.err);
    assert.match(dirty.out, /merge conflict/);
  });

  const kinds = (r: RunResult): string =>
    r.calls.map((c) => c.split(" ")[0]).join(",");
  const blocked = open("BLOCKED", [
    check("check", "pending"),
    check("Validate PR title", "pending"),
  ]);
  for (const [name, step] of [
    ["", blocked],
    [" and a gh that takes 0.3 s", { ...blocked, delay: 300 }],
  ] as const) {
    void test(`no outcome${name} exits 124 at the timeout, naming no call, one call pair per poll, a listen between`, async () => {
      const r = await run([step], ["--interval", "1", "--timeout", "3"]);
      assert.equal(r.code, 124, r.err);
      assert.match(
        r.out,
        /^PR 12: timed out after 3s, state OPEN, mergeStateStatus BLOCKED, pending required checks: check,Validate PR title\n$/,
      );
      assert.match(kinds(r), /^view,checks(,listen,view,checks)*$/);
    });
  }

  for (const [what, step] of [
    ["gh pr view", { view: "hang" as const }],
    ["gh pr checks", open("BLOCKED", "hang")],
  ] as const) {
    void test(`a hung ${what} is killed after the deadline and named`, async () => {
      const r = await run([step], ["--interval", "1", "--timeout", "1"]);
      assert.equal(r.code, 124, r.err);
      assert.match(
        r.out,
        new RegExp(`timed out after 1s, .*\\(${what} did not return\\)\n$`),
      );
      assert.ok(r.secs < 15, `took ${String(r.secs)}s`);
    });
  }

  const merged: PrStep = {
    view: { state: "MERGED", mergeStateStatus: "UNKNOWN" },
  };
  const arg = (call: string, flag: string): string | undefined =>
    call.split(" ")[call.split(" ").indexOf(flag) + 1];

  void test(`an event wakes the wait long before the interval`, async () => {
    const r = await run(
      [{ ...open("BLOCKED", [check("check", "pending")]), event: 300 }, merged],
      ["--interval", "60", "--timeout", "120"],
    );
    assert.equal(r.code, 0, r.err);
    assert.ok(r.secs < 20, `took ${String(r.secs)}s`);
    assert.equal(r.err, "");
    const listen = r.calls.filter((c) => c.startsWith("listen "));
    assert.equal(listen.length, 1);
    assert.equal(
      arg(listen[0] ?? "", "--resource"),
      "https://github.com/acme/app/pull/12",
    );
    assert.equal(arg(listen[0] ?? "", "--timeout"), "60");
    assert.match(
      arg(listen[0] ?? "", "--event") ?? "",
      /^com\.github\.pull_request\.state\.changed\.v1,.*check_suite\.status\.changed\.v1$/,
    );
  });

  void test(`the listen timeout is bounded by the remaining deadline`, async () => {
    const r = await run([open()], ["--interval", "60", "--timeout", "2"]);
    assert.equal(r.code, 124, r.err);
    assert.ok(r.secs < 15, `took ${String(r.secs)}s`);
    const listen = r.calls.filter((c) => c.startsWith("listen "));
    assert.ok(listen.length > 0);
    for (const c of listen) assert.ok(Number(arg(c, "--timeout")) <= 2, c);
  });

  void test(`an unavailable gh event listen is noted once and the wait polls on`, async () => {
    const r = await run([{ ...open(), event: "unsupported" }, open(), merged]);
    assert.equal(r.code, 0, r.err);
    assert.equal(
      r.err.trim(),
      'forge-watch: gh event listen unavailable (unknown command "event" for "gh"), polling every 1s',
    );
    assert.equal(
      kinds(r)
        .split(",")
        .filter((k) => k === "listen").length,
      1,
    );
  });

  void test(`a hung gh that forks and ignores SIGTERM is killed with its children`, async () => {
    const r = await run(
      [{ view: "stubborn" }],
      ["--interval", "1", "--timeout", "1"],
      {
        SHIM_NOEXEC: "1",
      },
    );
    assert.equal(r.code, 124, r.err);
    assert.match(r.out, /\(gh pr view did not return\)/);
    assert.ok(r.secs < 15, `took ${String(r.secs)}s`);
    assert.deepEqual(await survivors(r.file), []);
  });

  void test(`gh failing 3 polls in a row exits 5 with its error`, async () => {
    const r = await run([{ view: "error" }]);
    assert.equal(r.code, 5);
    assert.match(r.err, /failed 3 times in a row/);
    assert.match(r.err, /Could not resolve/);
  });

  void test(`a transient gh error and a PR without checks keep waiting`, async () => {
    const r = await run([
      { view: "error" },
      open("BLOCKED"),
      { view: "error" },
      { view: { state: "MERGED", mergeStateStatus: "UNKNOWN" } },
    ]);
    assert.equal(r.code, 0, r.err);
  });

  void test(`bad arguments exit 2`, async () => {
    assert.equal((await run([open()], ["--interval"])).code, 2);
    assert.equal((await run([open()], ["--timeout", "soon"])).code, 2);
    for (const bad of [
      "09",
      "08",
      "",
      "0",
      "-5",
      "1.5",
      " 5",
      "99999999999999999999",
      "86401",
    ]) {
      assert.equal(
        (await run([open()], ["--timeout", bad])).code,
        2,
        `--timeout '${bad}'`,
      );
    }
    for (const bad of ["08", "", "0", "3601"]) {
      assert.equal(
        (await run([open()], ["--interval", bad, "--timeout", "5"])).code,
        2,
        `--interval '${bad}'`,
      );
    }
    assert.equal((await run([open()], ["13"])).code, 2);
  });

  // A signal reaches the watch between polls or while it waits on gh; Windows has no SIGTERM.
  const terminated = async (
    steps: PrStep[],
    args: string[],
    ready: (file: string) => boolean,
    what: string,
  ): Promise<void> => {
    const { file, exe, argv, env } = setup(steps, args, { SHIM_NOEXEC: "1" });
    const child = spawn(exe, argv, { env, stdio: "ignore" });
    const exited = new Promise((resolve) => {
      child.on("exit", (code, signal) => {
        resolve(code ?? signal);
      });
    });
    for (let i = 0; i < 100 && !ready(file); i++) {
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.ok(ready(file), what);
    child.kill("SIGTERM");
    assert.equal(await exited, 143);
    assert.deepEqual(await survivors(file), []);
  };

  if (!win)
    void test("SIGTERM ends the wait and the running gh call with it", async () => {
      await terminated(
        [{ view: "stubborn" }],
        ["--interval", "1", "--timeout", "60"],
        (file) => pids(file).length > 0,
        "gh never started",
      );
    });

  if (!win)
    void test("SIGTERM during a listen call leaves no survivor", async () => {
      await terminated(
        [{ view: { state: "OPEN", mergeStateStatus: "BLOCKED" } }],
        ["--interval", "60", "--timeout", "120"],
        (file) =>
          existsSync(file + ".log") &&
          readFileSync(file + ".log", "utf8").includes("listen "),
        "gh event listen never started",
      );
    });
});
