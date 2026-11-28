import assert from "node:assert/strict";
import {
  execFileSync,
  type SpawnSyncReturns,
  spawnSync,
} from "node:child_process";
import { createHash } from "node:crypto";
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  rmSync,
  symlinkSync,
  readdirSync,
  lstatSync,
  linkSync,
  chmodSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { harnessPid, keeperArgv } from "../runtime/services/awake.mjs";
import { pinFile } from "../runtime/services/registration-loader.mjs";
import { resultGate } from "../runtime/handlers/stop/result-gate.mjs";
import type { CheckerOpts } from "../runtime/handlers/stop/result-gate.mjs";
import type { SyncRunner } from "../runtime/handlers/stop/runner.mjs";
import type { HookInput } from "../runtime/types.mjs";

const tmp = (): string => mkdtempSync(join(tmpdir(), "guard-test-"));
const LINT_ROOT = fileURLToPath(new URL("./.lint-test/", import.meta.url));

// The result gate. A registered run needs a trusted manifest: written to its own temp dir and made out of reach
// through the PrepareOptions probes (OUT_OF_REACH), as hooks/registration.test.mts does.
const TEMPLATE = ".acme/runs/{ticket_number}/result.json";
const RESULT_REL = ".acme/runs/12/result.json";
const posix = process.platform === "win32" ? { skip: "no posix" } : {};

const gateRepo = (result?: unknown, rel: string = RESULT_REL): string => {
  const repo = tmp();
  execFileSync("git", ["init", "-q", repo]);
  if (result !== undefined) {
    mkdirSync(dirname(join(repo, rel)), { recursive: true });
    writeFileSync(
      join(repo, rel),
      typeof result === "string" ? result : JSON.stringify(result),
    );
  }
  process.env.CLAUDE_PLUGIN_DATA = tmp();
  return repo;
};

const validResult = (over: Record<string, unknown> = {}) => ({
  schema: 2,
  ticket: "acme/app#12",
  run_id: "run-1",
  end_state: "done",
  reason: "",
  reason_code: null,
  phases: [
    {
      name: "gate",
      started_at: "2026-10-25T10:00:00Z",
      ended_at: "2026-10-25T10:01:00Z",
    },
  ],
  finished_at: "2026-10-25T10:02:00Z",
  ...over,
});

const OUT_OF_REACH = {
  writable: () => false,
  owner: () => false,
  readOnlyMount: () => false,
};
const manifest = (
  result: Record<string, unknown> | null = { file: TEMPLATE },
): string => {
  const p = join(tmp(), "run.json");
  writeFileSync(
    p,
    JSON.stringify({
      contract: 3,
      runner: "acme-runner",
      requires: result ? ["result-gate"] : [],
      ...(result ? { result } : {}),
    }),
  );
  return p;
};
const envFor = (
  m: string,
  extra: Record<string, string> = {},
): Record<string, string> => ({
  AGENT_RUN_MANIFEST: m,
  AGENT_RUN_ID: "run-1",
  AGENT_RUN_TICKET: "acme/app#12",
  ...extra,
});
const RUNTIME = envFor(manifest());
const ATTENDED = { ...RUNTIME, AGENT_RUN_MODE: "attended" };

const gate = (
  input: HookInput,
  env: NodeJS.ProcessEnv,
  run?: SyncRunner,
  onEvent?: (attrs: Record<string, unknown>) => void,
  opts: CheckerOpts = {},
): Promise<string | null> =>
  resultGate(input, run, env, onEvent, {
    ...OUT_OF_REACH,
    dataDir: process.env.CLAUDE_PLUGIN_DATA,
    ...opts,
  });
const gitFails: SyncRunner = () =>
  ({
    status: 128,
    stdout: "",
    stderr: "",
  }) as unknown as SpawnSyncReturns<string>;

// A checker module written into its own temp dir, and a registration that names it.
const checkerFile = (body: string): string => {
  const p = join(tmp(), "checker.mjs");
  writeFileSync(p, body);
  return p;
};
const passes = "export const resultErrors = () => []";
const strictEnv = (
  checker: string,
  extra: Record<string, string> = {},
): Record<string, string> =>
  envFor(manifest({ file: TEMPLATE, checker }), extra);
const STRICT = strictEnv(checkerFile(passes));

const UNATTENDED_HEAD = (n: number): RegExp =>
  new RegExp(
    `^Run result gate \\(block ${String(n)}; an unattended run's stop stays blocked until the result passes\\)`,
  );

const UNATTENDED_BLOCK =
  /^Run result gate: could not check the result for run run-1 \((.*)\); an unattended run never fails open, so the stop stays blocked\.$/;

// The block counter of run-1, where stop.mts keeps it.
const counterPath = (): string =>
  join(
    process.env.CLAUDE_PLUGIN_DATA ?? "",
    "result-gate",
    `${createHash("sha256").update("run-1").digest("hex").slice(0, 16)}.txt`,
  );
const plantCounter = (plant: (file: string) => void): string => {
  const cwd = gateRepo();
  const file = counterPath();
  mkdirSync(dirname(file), { recursive: true });
  plant(file);
  return cwd;
};
const mkfifo = (file: string): void => {
  assert.equal(spawnSync("mkfifo", [file]).status, 0);
};

// The data dir is writable by the agent, so a broken session pin must neither release a stop nor fail the registration.
const FORGERIES: [string, (dataDir: string, sid: string) => void][] = [
  [
    "another sha256 in the pin line",
    (d, sid) => {
      const f = pinFile(d, sid);
      const pin = JSON.parse(readFileSync(f, "utf8").split("\n")[0] ?? "") as {
        sha256: string;
      };
      pin.sha256 = "0".repeat(64);
      writeFileSync(f, `${JSON.stringify(pin)}\n`);
    },
  ],
  [
    "a directory at the pin path",
    (d, sid) => {
      rmSync(pinFile(d, sid), { force: true });
      mkdirSync(pinFile(d, sid));
    },
  ],
  [
    "a plain file at <data>/sessions",
    (d) => {
      rmSync(join(d, "sessions"), { recursive: true, force: true });
      writeFileSync(join(d, "sessions"), "x");
    },
  ],
  [
    "garbage in the pin line with another run id and mode",
    (d, sid) => {
      writeFileSync(
        pinFile(d, sid),
        `${JSON.stringify({ manifest: "/x", sha256: "f".repeat(64), run_id: "other", mode: "attended", ticket: "t" })}\n`,
      );
    },
  ],
];
const failingChecker = checkerFile(
  'export const resultErrors = () => ["acme says no"]',
);

const STOP_HOOK = fileURLToPath(new URL("./stop.mjs", import.meta.url));
// The emitted stop hook as a harness runs it: payload on stdin, one JSON object on stdout, exit 0. No GUARD_ variable but
// the ones passed leaks in.
const runStopHook = (
  payload: string,
  extraArgs: string[],
  env: Record<string, string>,
  nodeArgs: string[] = [],
) => {
  const clean = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => !k.startsWith("GUARD_")),
  );
  return spawnSync(process.execPath, [...nodeArgs, STOP_HOOK, ...extraArgs], {
    input: payload,
    encoding: "utf8",
    env: {
      ...clean,
      GUARD_STOP_CHECK: "off",
      GUARD_LIFECYCLE: "off",
      GUARD_OTEL: "off",
      AGENT_RUN_EVENTS_FILE: "",
      CLAUDE_PLUGIN_DATA: tmp(),
      ...env,
    },
  });
};

// A result file the agent could plant: the gate must answer promptly with a block, never hang or read it.
const plantResult = (make: (file: string) => void): string => {
  const cwd = gateRepo();
  const file = join(cwd, RESULT_REL);
  mkdirSync(dirname(file), { recursive: true });
  make(file);
  return cwd;
};
after(() => {
  rmSync(LINT_ROOT, { recursive: true, force: true });
});

delete process.env.GUARD_STOP_CHECK;
delete process.env.GUARD_STOP_TIMEOUT_MS;
for (const k of [
  "AGENT_RUN_ID",
  "AGENT_RUN_MANIFEST",
  "AGENT_RUN_TICKET",
  "AGENT_RUN_MODE",
  "GUARD_RESULT_GATE",
]) {
  Reflect.deleteProperty(process.env, k);
}

void test("result gate: an unattended run with no result file stays blocked on every stop, then passes with a valid result", async () => {
  const cwd = gateRepo();
  try {
    const first = await gate({ cwd }, RUNTIME);
    assert.match(
      first ?? "",
      /^Run result gate \(block 1; an unattended run's stop stays blocked until the result passes\): .*result\.json is not a valid result for run run-1:\nno such file\n/,
    );
    assert.match(
      first ?? "",
      /\nFix the result file until it passes the core check\.\nA subagent ignores this and ends its turn: the main session writes the file\.$/,
    );
    assert.doesNotMatch(first ?? "", /factory|write-result/i);
    const events: Record<string, unknown>[] = [];
    assert.match(
      (await gate({ cwd, stop_hook_active: true }, RUNTIME, undefined, (e) =>
        events.push(e),
      )) ?? "",
      UNATTENDED_HEAD(2),
    );
    for (let i = 3; i <= 10; i++) {
      assert.match(
        (await gate({ cwd }, RUNTIME, undefined, (e) => events.push(e))) ?? "",
        UNATTENDED_HEAD(i),
        `stop ${String(i)} stays blocked`,
      );
    }
    assert.deepEqual(
      events.map((e) => e.result),
      Array<string>(9).fill("block"),
    );
    assert.deepEqual(events[8], {
      result: "block",
      target: "result-gate",
      mode: "unattended",
      blocks: 10,
    });
    // another run has its own counter
    assert.match(
      (await gate({ cwd }, { ...RUNTIME, AGENT_RUN_ID: "run-2" })) ?? "",
      UNATTENDED_HEAD(1),
    );
    // the same run releases once its result passes
    assert.equal(await gate({ cwd: gateRepo(validResult()) }, RUNTIME), null);
  } finally {
    delete process.env.CLAUDE_PLUGIN_DATA;
  }
});

void test("result gate: an attended run without a checker still releases after two blocks", async () => {
  // an attended gate only holds a result file that names the run
  const cwd = gateRepo(validResult({ ticket: 12 }));
  try {
    const events: Record<string, unknown>[] = [];
    assert.match(
      (await gate({ cwd }, ATTENDED)) ?? "",
      /^Run result gate \(block 1 of 2\)/,
    );
    assert.match(
      (await gate({ cwd }, ATTENDED, undefined, (e) => events.push(e))) ?? "",
      /^Run result gate \(block 2 of 2\)/,
    );
    assert.equal(
      await gate({ cwd }, ATTENDED, undefined, (e) => events.push(e)),
      null,
    );
    assert.deepEqual(events, [
      {
        result: "block",
        target: "result-gate",
        mode: "attended",
        blocks: 2,
      },
      { result: "capped", target: "result-gate", mode: "attended" },
    ]);
  } finally {
    delete process.env.CLAUDE_PLUGIN_DATA;
  }
});

void test("result gate: an unattended run's invalid result, broken JSON, another run's or ticket's file blocks with the errors; a valid one passes", async () => {
  try {
    assert.match(
      (await gate({ cwd: gateRepo(validResult({ ticket: 12 })) }, RUNTIME)) ??
        "",
      /ticket must be a string of the form/,
    );
    assert.match(
      (await gate({ cwd: gateRepo('{"schema": 2,') }, RUNTIME)) ?? "",
      /not valid JSON/,
    );
    assert.match(
      (await gate(
        { cwd: gateRepo(validResult({ run_id: "run-0" })) },
        RUNTIME,
      )) ?? "",
      /run_id "run-0" differs from AGENT_RUN_ID "run-1"/,
    );
    assert.match(
      (await gate(
        { cwd: gateRepo(validResult({ ticket: "acme/app#13" })) },
        RUNTIME,
      )) ?? "",
      /ticket "acme\/app#13" differs from AGENT_RUN_TICKET "acme\/app#12"/,
    );
    assert.equal(await gate({ cwd: gateRepo(validResult()) }, RUNTIME), null);
  } finally {
    delete process.env.CLAUDE_PLUGIN_DATA;
  }
});

void test("result gate: the manifest's hint replaces the default one, and strict has its own default", async () => {
  try {
    const hint = "Write it with `acme-write`, then run `acme-verify`.";
    const out = await gate(
      { cwd: gateRepo() },
      envFor(manifest({ file: TEMPLATE, hint })),
    );
    assert.match(
      out ?? "",
      /\nno such file\nWrite it with `acme-write`, then run `acme-verify`\.\nA subagent ignores this/,
    );
    assert.doesNotMatch(out ?? "", /Fix the result file/);
    const strict = await gate({ cwd: gateRepo() }, STRICT);
    assert.match(
      strict ?? "",
      /\nFix the result file until it passes the core check and the runner's checker; never edit the checker\.\nA subagent/,
    );
    const strictHint = await gate(
      { cwd: gateRepo() },
      envFor(manifest({ file: TEMPLATE, hint, checker: checkerFile(passes) })),
    );
    assert.match(strictHint ?? "", /\nWrite it with `acme-write`/);
    assert.doesNotMatch(strictHint ?? "", /never edit the checker/);
  } finally {
    delete process.env.CLAUDE_PLUGIN_DATA;
  }
});

void test("result gate: a result.file with {run_id} only works without AGENT_RUN_TICKET, and compares no ticket", async () => {
  try {
    const env: Record<string, string | undefined> = envFor(
      manifest({ file: ".acme/runs/{run_id}/result.json" }),
    );
    delete env.AGENT_RUN_TICKET;
    const rel = ".acme/runs/run-1/result.json";
    const other = validResult({ ticket: "acme/app#99" });
    assert.equal(await gate({ cwd: gateRepo(other, rel) }, env), null);
    assert.match(
      (await gate({ cwd: gateRepo(undefined, rel) }, env)) ?? "",
      /\.acme\/runs\/run-1\/result\.json is not a valid result[\s\S]*no such file/,
    );
  } finally {
    delete process.env.CLAUDE_PLUGIN_DATA;
  }
});

void test("result gate: an attended run is held only to an invalid file carrying its own run id", async () => {
  try {
    assert.equal(await gate({ cwd: gateRepo() }, ATTENDED), null);
    assert.equal(await gate({ cwd: gateRepo("not json") }, ATTENDED), null);
    assert.equal(
      await gate(
        { cwd: gateRepo(validResult({ run_id: "other", ticket: 12 })) },
        ATTENDED,
      ),
      null,
    );
    assert.equal(await gate({ cwd: gateRepo(validResult()) }, ATTENDED), null);
    const events: Record<string, unknown>[] = [];
    assert.match(
      (await gate(
        { cwd: gateRepo(validResult({ ticket: 12 })) },
        ATTENDED,
        undefined,
        (e) => events.push(e),
      )) ?? "",
      /block 1 of 2[\s\S]*ticket must be a string/,
    );
    assert.deepEqual(events, [
      { result: "block", target: "result-gate", mode: "attended", blocks: 1 },
    ]);
  } finally {
    delete process.env.CLAUDE_PLUGIN_DATA;
  }
});

// A result file path that leaves the repo or lands in .git or .github is a gate error: an unattended run stays blocked.
void test(
  "result gate: a result file path through a symlink outside the repo or into .git or .github blocks an unattended run",
  posix,
  async () => {
    try {
      const outside = tmp();
      const out = gateRepo();
      symlinkSync(outside, join(out, ".acme"));
      const outOut = await gate({ cwd: out }, RUNTIME);
      assert.match(outOut ?? "", UNATTENDED_BLOCK);
      assert.match(outOut ?? "", /result file resolves outside the repo/);
      assert.doesNotMatch(outOut ?? "", /block \d of 2/);
      assert.deepEqual(readdirSync(outside), []);
      // an attended gate error fails open
      assert.equal(await gate({ cwd: out }, ATTENDED), null);
      for (const name of [
        ".git",
        ".github",
        ".GIT",
        "GIT~1",
        "github~2",
        ".git.",
        ".git ",
        ".github. .",
      ]) {
        const repo = gateRepo();
        mkdirSync(join(repo, name), { recursive: true });
        symlinkSync(name, join(repo, ".acme"));
        assert.match(
          (await gate({ cwd: repo }, RUNTIME)) ?? "",
          /result file resolves under \.git or \.github/,
          name,
        );
      }
      // a symlink that stays inside the repo is followed
      const inside = gateRepo(validResult(), "real/runs/12/result.json");
      symlinkSync("real", join(inside, ".acme"));
      assert.equal(await gate({ cwd: inside }, RUNTIME), null);
    } finally {
      delete process.env.CLAUDE_PLUGIN_DATA;
    }
  },
);

void test("result gate: a counter forged to 2 or 99 does not release an unattended run; an attended one still releases at 2", async () => {
  try {
    for (const [forged, next] of [
      ["2", 3],
      ["99", 100],
    ] as const) {
      const cwd = plantCounter((f) => {
        writeFileSync(f, forged);
      });
      assert.match(
        (await gate({ cwd }, RUNTIME)) ?? "",
        UNATTENDED_HEAD(next),
        forged,
      );
      assert.equal(readFileSync(counterPath(), "utf8"), String(next));
    }
    const cwd = plantCounter((f) => {
      writeFileSync(f, "2");
    });
    assert.equal(await gate({ cwd }, ATTENDED), null);
  } finally {
    delete process.env.CLAUDE_PLUGIN_DATA;
  }
});

void test("result gate: a forged or broken session pin never releases a stop, unattended or strict, and a passing result releases it", async () => {
  try {
    for (const [name, forge] of FORGERIES) {
      for (const [kind, failing, passing] of [
        ["unattended", envFor(manifest()), envFor(manifest())],
        ["strict", strictEnv(failingChecker), strictEnv(checkerFile(passes))],
      ] as const) {
        for (const counter of [false, true]) {
          const cwd = gateRepo();
          const dataDir = process.env.CLAUDE_PLUGIN_DATA ?? "";
          const sid = `s-forge-${kind}`;
          const input = { cwd, session_id: sid };
          const label = `${name} / ${kind} / counter=${String(counter)}`;
          const result = join(cwd, RESULT_REL);
          mkdirSync(dirname(result), { recursive: true });
          // a result the failing checker rejects, or none at all
          if (kind === "strict")
            writeFileSync(result, JSON.stringify(validResult()));
          // the pin exists from the first call
          assert.match(
            (await gate(input, failing)) ?? "",
            /Run result gate/,
            label,
          );
          forge(dataDir, sid);
          if (counter) {
            const key = createHash("sha256")
              .update(`registration:${sid}`)
              .digest("hex")
              .slice(0, 16);
            mkdirSync(join(dataDir, "result-gate"), { recursive: true });
            writeFileSync(join(dataDir, "result-gate", `${key}.txt`), "2");
          }
          for (let i = 0; i < 5; i++) {
            const out = (await gate(input, failing)) ?? "";
            assert.match(out, /^Run result gate/, `${label} stop ${String(i)}`);
            assert.doesNotMatch(out, /registration failed/, label);
          }
          // a passing result releases it
          writeFileSync(result, JSON.stringify(validResult()));
          const wasStrict = kind === "strict";
          assert.equal(
            await gate(input, wasStrict ? passing : failing),
            null,
            label,
          );
        }
      }
    }
  } finally {
    delete process.env.CLAUDE_PLUGIN_DATA;
  }
});

void test("result gate: a pin that names another run id or mode does not change the run's mode", async () => {
  try {
    const cwd = gateRepo();
    const dataDir = process.env.CLAUDE_PLUGIN_DATA ?? "";
    const input = { cwd, session_id: "s-mode" };
    await gate(input, RUNTIME);
    FORGERIES[3]?.[1](dataDir, "s-mode");
    // the env says unattended: still blocked on a missing result, however the pin reads
    assert.match((await gate(input, RUNTIME)) ?? "", UNATTENDED_HEAD(2));
  } finally {
    delete process.env.CLAUDE_PLUGIN_DATA;
  }
});

void test("result gate: a malformed, empty or oversized counter counts as 0, so the block is counted", async () => {
  try {
    for (const text of ["x", "-1", "1e3", "1".repeat(70), "", "1\n2"]) {
      const cwd = plantCounter((f) => {
        writeFileSync(f, text);
      });
      assert.match(
        (await gate({ cwd }, RUNTIME)) ?? "",
        UNATTENDED_HEAD(1),
        JSON.stringify(text),
      );
      assert.equal(readFileSync(counterPath(), "utf8"), "1");
    }
    const cwd = plantCounter((f) => {
      writeFileSync(f, " 1\n");
    });
    assert.match((await gate({ cwd }, RUNTIME)) ?? "", UNATTENDED_HEAD(2));
  } finally {
    delete process.env.CLAUDE_PLUGIN_DATA;
  }
});

void test(
  "result gate: a FIFO at the counter path is read without hanging, replaced by a regular file and counted",
  posix,
  async () => {
    try {
      const cwd = plantCounter(mkfifo);
      const started = Date.now();
      assert.match((await gate({ cwd }, RUNTIME)) ?? "", UNATTENDED_HEAD(1));
      assert.ok(Date.now() - started < 5000);
      assert.ok(lstatSync(counterPath()).isFile());
      assert.equal(readFileSync(counterPath(), "utf8"), "1");
    } finally {
      delete process.env.CLAUDE_PLUGIN_DATA;
    }
  },
);

void test(
  "result gate: a symlink at the counter path is not followed: replaced, counted, its target untouched",
  posix,
  async () => {
    try {
      const target = join(tmp(), "target.txt");
      writeFileSync(target, "9");
      for (const to of [target, "/dev/null"]) {
        const cwd = plantCounter((f) => {
          symlinkSync(to, f);
        });
        assert.match((await gate({ cwd }, RUNTIME)) ?? "", UNATTENDED_HEAD(1));
        assert.ok(lstatSync(counterPath()).isFile());
        assert.equal(readFileSync(counterPath(), "utf8"), "1");
      }
      assert.equal(readFileSync(target, "utf8"), "9");
    } finally {
      delete process.env.CLAUDE_PLUGIN_DATA;
    }
  },
);

void test("result gate: a hardlink at the counter path is replaced and counted, the other link untouched", async () => {
  try {
    const other = join(tmp(), "other.txt");
    writeFileSync(other, "9");
    const cwd = plantCounter((f) => {
      linkSync(other, f);
    });
    assert.match((await gate({ cwd }, RUNTIME)) ?? "", UNATTENDED_HEAD(1));
    assert.equal(readFileSync(other, "utf8"), "9");
    assert.equal(readFileSync(counterPath(), "utf8"), "1");
    assert.equal(lstatSync(counterPath()).nlink, 1);
  } finally {
    delete process.env.CLAUDE_PLUGIN_DATA;
  }
});

void test("result gate: a directory at the counter path fails the write: an unattended run blocks closed, an attended one goes", async () => {
  try {
    const cwd = plantCounter((f) => {
      mkdirSync(f);
    });
    const out = (await gate({ cwd }, RUNTIME)) ?? "";
    assert.match(out, UNATTENDED_BLOCK);
    assert.doesNotMatch(out, /block \d of 2/);
    assert.deepEqual(
      readdirSync(dirname(counterPath())).filter((n) => n.endsWith(".tmp")),
      [],
    );
    assert.equal(await gate({ cwd }, ATTENDED), null);
  } finally {
    delete process.env.CLAUDE_PLUGIN_DATA;
  }
});

void test(
  "result gate: an unwritable counter directory blocks an unattended run closed",
  {
    skip:
      process.platform === "win32" ||
      (process.getuid?.() ?? 1) === 0 ||
      undefined,
  },
  async () => {
    try {
      const cwd = plantCounter(() => {
        // the directory exists; only its mode changes
      });
      chmodSync(dirname(counterPath()), 0);
      try {
        assert.match((await gate({ cwd }, RUNTIME)) ?? "", UNATTENDED_BLOCK);
      } finally {
        chmodSync(dirname(counterPath()), 0o700);
      }
    } finally {
      delete process.env.CLAUDE_PLUGIN_DATA;
    }
  },
);

void test("result gate: strict mode is never capped whatever sits at the counter path, and replaces a FIFO or symlink", async () => {
  try {
    for (const [text, n] of [
      ["2", 3],
      ["garbage", 1],
      ["9".repeat(70), 1],
    ] as const) {
      const cwd = plantCounter((f) => {
        writeFileSync(f, text);
      });
      assert.match(
        (await gate({ cwd }, STRICT)) ?? "",
        new RegExp(
          `block ${String(n)}; the registration names a result checker`,
        ),
        text,
      );
    }
    if (process.platform !== "win32") {
      const cwd = plantCounter(mkfifo);
      assert.match((await gate({ cwd }, STRICT)) ?? "", /block 1; the reg/);
      assert.ok(lstatSync(counterPath()).isFile());
      assert.equal(readFileSync(counterPath(), "utf8"), "1");

      const target = join(tmp(), "target.txt");
      writeFileSync(target, "untouched");
      const linked = plantCounter((f) => {
        symlinkSync(target, f);
      });
      assert.match(
        (await gate({ cwd: linked }, STRICT)) ?? "",
        /block 1; the reg/,
      );
      assert.ok(lstatSync(counterPath()).isFile());
      assert.equal(readFileSync(target, "utf8"), "untouched");
    }
  } finally {
    delete process.env.CLAUDE_PLUGIN_DATA;
  }
});

void test("result gate: the stop hook CLI blocks a run on an uncaught exception and exits 0, a run-less stop stays silent", () => {
  const dir = tmp();
  const preload = join(dir, "crash.mjs");
  writeFileSync(
    preload,
    'setTimeout(() => { throw new Error("boom"); }, 0);\n',
  );
  const cwd = gateRepo();
  delete process.env.CLAUDE_PLUGIN_DATA;
  const payload = JSON.stringify({ cwd, hook_event_name: "Stop" });
  const run = (env: Record<string, string>) =>
    runStopHook(payload, [], env, ["--import", pathToFileURL(preload).href]);
  const blocked = run({ AGENT_RUN_ID: "run-1" });
  assert.equal(blocked.status, 0, blocked.stderr);
  const out = JSON.parse(blocked.stdout) as Record<string, unknown>;
  assert.equal(out.decision, "block");
  assert.match(String(out.reason), /^Run registration failed/);
  const free = run({});
  assert.equal(free.status, 0, free.stderr);
  assert.equal(free.stdout, "");
});

void test("result gate: a crash after the gate answered does not block the stop", () => {
  const dir = tmp();
  const preload = join(dir, "flush.mjs");
  // the final flush throws: after the gate answered, outside every try
  writeFileSync(
    preload,
    'const w = process.stdout.write.bind(process.stdout);\nprocess.stdout.write = (c, ...a) => { if (c === "") throw new Error("boom"); return w(c, ...a); };\n',
  );
  const cwd = gateRepo();
  delete process.env.CLAUDE_PLUGIN_DATA;
  const r = runStopHook(
    JSON.stringify({ cwd, hook_event_name: "Stop" }),
    [],
    {},
    ["--import", pathToFileURL(preload).href],
  );
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, "");
});

void test("result gate: a counter that cannot be written blocks an unattended run and lets an attended one go", async () => {
  try {
    const cwd = gateRepo(validResult({ ticket: 12 }));
    writeFileSync(
      join(process.env.CLAUDE_PLUGIN_DATA ?? "", "result-gate"),
      "",
    );
    assert.match((await gate({ cwd }, RUNTIME)) ?? "", UNATTENDED_BLOCK);
    assert.equal(await gate({ cwd }, ATTENDED), null);
  } finally {
    delete process.env.CLAUDE_PLUGIN_DATA;
  }
});

void test("result gate: a broken checker blocks with the reason, and the core errors stay", async () => {
  try {
    for (const [body, reason] of [
      ["throw new Error('at import')", /did not load \(at import\)/],
      ["export const other = 1", /exports no resultErrors function/],
      [
        "export const resultErrors = () => { throw new Error('boom') }",
        /threw \(boom\)/,
      ],
    ] as const) {
      const out = await gate(
        { cwd: gateRepo(validResult()) },
        strictEnv(checkerFile(body)),
      );
      assert.match(
        out ?? "",
        /block 1; the registration names a result checker/,
      );
      assert.match(out ?? "", /\(result\.checker\) could not run: /);
      assert.match(out ?? "", reason);
    }
  } finally {
    delete process.env.CLAUDE_PLUGIN_DATA;
  }
});

void test("result gate: a checker the trust checks refuse fails the registration, and the stop stays blocked", async () => {
  try {
    const env = strictEnv(checkerFile(passes));
    const refuseChecker = {
      writable: (t: string) => t.endsWith("checker.mjs"),
      owner: () => false,
    };
    for (const make of [() => gateRepo(validResult()), () => gateRepo()]) {
      const cwd = make();
      const out = await gate({ cwd }, env, undefined, undefined, refuseChecker);
      assert.match(
        out ?? "",
        /^Run registration failed: .*result\.checker .*writable by this user/,
      );
      assert.match(out ?? "", / \(block 1 of 2\)$/);
    }
    // the gate switch does not turn it off
    const off = await gate(
      { cwd: gateRepo(validResult()) },
      { ...env, GUARD_RESULT_GATE: "off" },
      undefined,
      undefined,
      refuseChecker,
    );
    assert.match(off ?? "", /^Run registration failed/);
    const missing = await gate(
      { cwd: gateRepo(validResult()) },
      strictEnv(join(tmp(), "missing.mjs")),
    );
    assert.match(missing ?? "", /^Run registration failed: .*no such file/);
  } finally {
    delete process.env.CLAUDE_PLUGIN_DATA;
  }
});

void test("result gate: a vetted checker passes a valid result, adds its errors and cannot loosen the core", async () => {
  try {
    assert.equal(await gate({ cwd: gateRepo(validResult()) }, STRICT), null);
    const added = await gate(
      { cwd: gateRepo(validResult()) },
      strictEnv(checkerFile("export const resultErrors = () => ['custom']")),
    );
    assert.match(
      added ?? "",
      /block 1; the registration names a result checker[\s\S]*\ncustom\n/,
    );
    const loose = await gate(
      { cwd: gateRepo(validResult({ run_id: "other" })) },
      STRICT,
    );
    assert.match(
      loose ?? "",
      /run_id "other" differs from AGENT_RUN_ID "run-1"/,
    );
    const dup = await gate(
      { cwd: gateRepo(validResult({ end_state: "" })) },
      strictEnv(
        checkerFile(
          "export const resultErrors = () => ['end_state must be a non-empty string, got \"\"', 'custom', 'custom']",
        ),
      ),
    );
    assert.equal(
      (dup ?? "").split("\n").filter((l) => l.startsWith("end_state must"))
        .length,
      1,
    );
    assert.equal(
      (dup ?? "").split("\n").filter((l) => l === "custom").length,
      1,
    );
    const slow = await gate(
      { cwd: gateRepo(validResult()) },
      strictEnv(checkerFile("export const resultErrors = () => { for (;;); }")),
      undefined,
      undefined,
      { timeoutMs: 300 },
    );
    assert.match(slow ?? "", /could not run: timed out after 0\.3 s/);
  } finally {
    delete process.env.CLAUDE_PLUGIN_DATA;
  }
});

void test("result gate: the checker gets the run's environment, AGENT_RUN_FILE resolved against the session's directory", async () => {
  try {
    const cwd = gateRepo(validResult());
    const checker = checkerFile(
      "export const resultErrors = (r, env) => [`id=${env.AGENT_RUN_ID} file=${env.AGENT_RUN_FILE}`]",
    );
    const out = await gate(
      { cwd },
      strictEnv(checker, { AGENT_RUN_FILE: "run.json" }),
    );
    assert.ok(
      (out ?? "").includes(`id=run-1 file=${join(cwd, "run.json")}`),
      out ?? "null",
    );
  } finally {
    delete process.env.CLAUDE_PLUGIN_DATA;
  }
});

void test("result gate: strict and unattended modes are never capped", async () => {
  try {
    const events: Record<string, unknown>[] = [];
    const cwd = gateRepo();
    for (let i = 1; i <= 4; i++) {
      const out = await gate({ cwd }, STRICT, undefined, (e) => events.push(e));
      assert.ok(
        out?.startsWith(
          `Run result gate (block ${String(i)}; the registration names a result checker, so the stop stays blocked until the result passes)`,
        ),
        out ?? "null",
      );
    }
    assert.deepEqual(
      events.map((e) => e.result),
      ["block", "block", "block", "block"],
    );
    const plain = gateRepo();
    for (let i = 0; i < 10; i++) {
      assert.ok(await gate({ cwd: plain }, RUNTIME));
    }
  } finally {
    delete process.env.CLAUDE_PLUGIN_DATA;
  }
});

void test("result check: a BOM and CRLF line ends in the result file are read", async () => {
  try {
    const text = `﻿${JSON.stringify(validResult(), null, 2).replace(/\n/g, "\r\n")}`;
    assert.equal(await gate({ cwd: gateRepo(text) }, RUNTIME), null);
    assert.equal(await gate({ cwd: gateRepo(text) }, STRICT), null);
  } finally {
    delete process.env.CLAUDE_PLUGIN_DATA;
  }
});

void test("result gate: an attended run keeps its semantics when the registration names a checker", async () => {
  try {
    const env = { ...STRICT, AGENT_RUN_MODE: "attended" };
    assert.equal(await gate({ cwd: gateRepo() }, env), null);
    assert.equal(await gate({ cwd: gateRepo("not json") }, env), null);
    assert.equal(
      await gate(
        { cwd: gateRepo(validResult({ run_id: "other", ticket: 12 })) },
        env,
      ),
      null,
    );
    assert.equal(await gate({ cwd: gateRepo("[]") }, env), null);
    assert.equal(await gate({ cwd: gateRepo(validResult()) }, env), null);
    const out = await gate(
      { cwd: gateRepo(validResult({ ticket: 12 })) },
      strictEnv(checkerFile("export const resultErrors = () => ['custom']"), {
        AGENT_RUN_MODE: "attended",
      }),
    );
    assert.match(
      out ?? "",
      /block 1; the registration names a result checker[\s\S]*ticket must be a string[\s\S]*\ncustom\n/,
    );
    // strict: its own errors do not fail open
    assert.match(
      (await gate({ cwd: gateRepo() }, env, gitFails)) ?? "",
      /could not check the result for run run-1 \(git rev-parse failed\)/,
    );
  } finally {
    delete process.env.CLAUDE_PLUGIN_DATA;
  }
});

void test(
  "result gate: a FIFO or a device at the result file is a read error, never a hang",
  { skip: process.platform === "win32", timeout: 30_000 },
  async () => {
    try {
      const fifo = plantResult(mkfifo);
      for (const env of [RUNTIME, STRICT]) {
        const started = Date.now();
        const out = await gate({ cwd: fifo }, env);
        assert.match(
          out ?? "",
          /result\.json is not a valid result[\s\S]*\nnot a regular file\n/,
        );
        assert.ok(Date.now() - started < 10_000);
      }
      // a symlink to /dev/zero resolves outside the repo: a gate error, not a read
      const zero = plantResult((f) => {
        symlinkSync("/dev/zero", f);
      });
      assert.match(
        (await gate({ cwd: zero }, RUNTIME)) ?? "",
        /result file resolves outside the repo/,
      );
    } finally {
      delete process.env.CLAUDE_PLUGIN_DATA;
    }
  },
);

void test("result gate: a result file over 1 MiB is blocked as too large, not read", async () => {
  try {
    const cwd = plantResult((f) => {
      writeFileSync(f, ` ${"x".repeat(1024 * 1024)}`);
    });
    for (const env of [RUNTIME, STRICT]) {
      assert.match(
        (await gate({ cwd }, env)) ?? "",
        /\ntoo large \(over 1 MiB\)\n/,
      );
    }
    // an attended run keeps returning null on any read failure
    assert.equal(await gate({ cwd }, ATTENDED), null);
  } finally {
    delete process.env.CLAUDE_PLUGIN_DATA;
  }
});

void test("result gate: a failed registration blocks twice per session even with the gate off, then is capped; a changed manifest fails it", async () => {
  try {
    const cwd = gateRepo();
    const events: Record<string, unknown>[] = [];
    // the tool wording ("Every tool call in this run" or "...guard sees...") is not under test
    const why = (n: number): RegExp =>
      new RegExp(
        `^Run registration failed: AGENT_RUN_ID is set but AGENT_RUN_MANIFEST is not\\. (Guard denies )?[Ee]very tool call [^.]* until the runner fixes its registration; stop and report it\\. \\(block ${String(n)} of 2\\)$`,
      );
    const offEnv = { AGENT_RUN_ID: "run-1", GUARD_RESULT_GATE: "off" };
    const first = { cwd, session_id: "s-reg-a" };
    const onEvent = (e: Record<string, unknown>): void => {
      events.push(e);
    };
    assert.match((await gate(first, offEnv, undefined, onEvent)) ?? "", why(1));
    assert.match((await gate(first, offEnv, undefined, onEvent)) ?? "", why(2));
    assert.equal(await gate(first, offEnv, undefined, onEvent), null);
    assert.deepEqual(events, [
      {
        result: "registration",
        target: "result-gate",
        rule: "run-registration",
        blocks: 1,
      },
      {
        result: "registration",
        target: "result-gate",
        rule: "run-registration",
        blocks: 2,
      },
      { result: "capped", target: "result-gate", rule: "run-registration" },
    ]);
    // another session starts again
    assert.match(
      (await gate({ cwd, session_id: "s-reg-b" }, offEnv)) ?? "",
      / \(block 1 of 2\)$/,
    );
    // still blocks with the gate on
    assert.match(
      (await gate({ cwd, session_id: "s-reg-c" }, { AGENT_RUN_ID: "run-1" })) ??
        "",
      /^Run registration failed: .* \(block 1 of 2\)$/,
    );

    // a manifest that changes after the session pinned it
    const m = manifest();
    const env = envFor(m);
    const input = { cwd, session_id: "s-pin" };
    assert.equal(await gate(input, { ...env, GUARD_RESULT_GATE: "off" }), null);
    writeFileSync(
      m,
      JSON.stringify({
        contract: 3,
        runner: "acme-runner",
        requires: ["result-gate"],
        result: { file: ".acme/other/{ticket_number}.json" },
      }),
    );
    // the pin is not the authority at stop: the changed manifest still passes its trust checks, so it is the run
    assert.equal(await gate(input, { ...env, GUARD_RESULT_GATE: "off" }), null);
    // a manifest that stops passing its trust checks is a real failure, capped as before
    rmSync(m);
    const real = { cwd, session_id: "s-gone" };
    for (const n of [1, 2]) {
      assert.match(
        (await gate(real, env)) ?? "",
        new RegExp(
          `^Run registration failed: .* \\(block ${String(n)} of 2\\)$`,
        ),
      );
    }
    assert.equal(await gate(real, env), null);
  } finally {
    delete process.env.CLAUDE_PLUGIN_DATA;
  }
});

void test("result gate: with no session id the registration cap is keyed on the cwd and process id", async () => {
  try {
    const cwdA = gateRepo();
    const cwdB = tmp();
    const env = { AGENT_RUN_ID: "run-1" };
    const blocks = async (cwd: string): Promise<(string | null)[]> => [
      await gate({ cwd }, env),
      await gate({ cwd }, env),
      await gate({ cwd }, env),
    ];
    const a = await blocks(cwdA);
    assert.match(a[0] ?? "", / \(block 1 of 2\)$/);
    assert.match(a[1] ?? "", / \(block 2 of 2\)$/);
    assert.equal(a[2], null);
    // another cwd on the same host is another session
    const b = await blocks(cwdB);
    assert.match(b[0] ?? "", / \(block 1 of 2\)$/);
    assert.equal(b[2], null);
    // a session id keeps its own counter, whatever the cwd
    assert.match(
      (await gate({ cwd: cwdA, session_id: "s-keyed" }, env)) ?? "",
      / \(block 1 of 2\)$/,
    );
  } finally {
    delete process.env.CLAUDE_PLUGIN_DATA;
  }
});

void test("stop hook CLI: a failed registration block is capped at two per session", () => {
  const cwd = gateRepo();
  const data = tmp();
  const payload = JSON.stringify({
    cwd,
    hook_event_name: "Stop",
    session_id: "s-cli-cap",
  });
  const env = { AGENT_RUN_ID: "run-1", CLAUDE_PLUGIN_DATA: data };
  for (const n of [1, 2]) {
    const r = runStopHook(payload, [], env);
    assert.match(
      (JSON.parse(r.stdout) as { reason: string }).reason,
      new RegExp(`\\(block ${String(n)} of 2\\)$`),
    );
  }
  assert.equal(runStopHook(payload, [], env).stdout, "");
  // a new session starts again
  const other = runStopHook(payload.replace("s-cli-cap", "s-cli-2"), [], env);
  assert.match(other.stdout, /block 1 of 2/);
});

void test("result check: the stop hook CLI blocks a failed registration, once, in each harness's shape", () => {
  const cwd = gateRepo();
  delete process.env.CLAUDE_PLUGIN_DATA;
  const env = { AGENT_RUN_ID: "run-1" };
  const payload = JSON.stringify({ cwd, hook_event_name: "Stop" });
  const reason = /^Run registration failed: AGENT_RUN_ID is set but/;

  const claude = runStopHook(payload, [], env);
  assert.equal(claude.status, 0, claude.stderr);
  const c = JSON.parse(claude.stdout) as Record<string, unknown>;
  assert.equal(c.decision, "block");
  assert.match(String(c.reason), reason);
  assert.match(String(c.reason), / \(block 1 of 2\)$/);
  assert.equal(
    (c.hookSpecificOutput as { decision: string }).decision,
    "block",
  );

  const codex = runStopHook(payload, ["--harness=codex"], env);
  assert.equal(codex.status, 0, codex.stderr);
  const x = JSON.parse(codex.stdout) as Record<string, unknown>;
  assert.deepEqual(Object.keys(x).sort(), ["decision", "reason"]);
  assert.equal(x.decision, "block");
  assert.match(String(x.reason), reason);

  const anti = runStopHook(payload, ["--harness=antigravity"], env);
  assert.equal(anti.status, 0, anti.stderr);
  const a = JSON.parse(anti.stdout) as Record<string, unknown>;
  assert.equal(a.decision, "continue");
  assert.match(String(a.reason), reason);

  // the gate switch does not turn it off
  const off = runStopHook(payload, [], { ...env, GUARD_RESULT_GATE: "off" });
  assert.equal(
    (JSON.parse(off.stdout) as { decision: string }).decision,
    "block",
  );
});

void test("result check: the stop hook CLI lets a stop with no run go", () => {
  const cwd = gateRepo();
  delete process.env.CLAUDE_PLUGIN_DATA;
  const payload = JSON.stringify({ cwd, hook_event_name: "Stop" });
  const free = runStopHook(payload, [], {});
  assert.equal(free.status, 0, free.stderr);
  assert.equal(free.stdout, "");
});

void test("result check: the stop hook CLI keeps a stop blocked on an unreadable payload when a run is identified, and lets a run-less one go", () => {
  for (const [args, decision] of [
    [[], "block"],
    [["--harness=codex"], "block"],
    [["--harness=antigravity"], "continue"],
  ] as const) {
    const blocked = runStopHook("{", [...args], { AGENT_RUN_ID: "run-1" });
    assert.equal(blocked.status, 0, blocked.stderr);
    const out = JSON.parse(blocked.stdout) as {
      decision: string;
      reason: string;
    };
    assert.equal(out.decision, decision);
    assert.match(out.reason, /^Run registration failed/);
  }
  const free = runStopHook("{", [], {});
  assert.equal(free.status, 0, free.stderr);
  assert.equal(free.stdout, "");
});

void test("stop cap: an unreadable payload with no session id is capped per harness process, across spawned stop hooks", () => {
  const data = tmp();
  const run = () =>
    runStopHook("{", [], { AGENT_RUN_ID: "run-1", CLAUDE_PLUGIN_DATA: data });
  const outs = [run(), run(), run()].map((r) => {
    assert.equal(r.status, 0, r.stderr);
    return r.stdout;
  });
  assert.match(outs[0] ?? "", /block 1 of 2/);
  assert.match(outs[1] ?? "", /block 2 of 2/);
  assert.equal(outs[2], "");
  assert.equal(readdirSync(join(data, "result-gate")).length, 1);
});

void test("awake: walks past shells to the harness pid", () => {
  const tree: Record<number, { name: string; ppid: number }> = {
    10: { ppid: 9, name: "bash" },
    9: { ppid: 8, name: "/bin/zsh" },
    8: { ppid: 1, name: "claude" },
  };
  const lookup = (p: number) => {
    const item = tree[p];
    return item
      ? { ...item, name: item.name.split("/").pop() ?? item.name }
      : null;
  };
  assert.equal(harnessPid(10, lookup), 8);
  assert.equal(harnessPid(8, lookup), 8);
  assert.equal(harnessPid(42, lookup), 42);
});

void test("awake: one keeper per OS, tied to the harness pid", () => {
  assert.deepEqual(keeperArgv(8, "darwin"), ["caffeinate", "-i", "-w", "8"]);
  assert.ok(keeperArgv(8, "linux")?.includes("--pid=8"));
  const win = keeperArgv(8, "win32");
  assert.ok(win);
  assert.equal(win[0], "powershell");
  const encoded = win[win.length - 1] ?? "";
  const script = Buffer.from(encoded, "base64").toString("utf16le");
  assert.match(script, /SetThreadExecutionState\(\[uint32\]2147483649\)/);
  assert.match(script, /Wait-Process -Id 8/);
  assert.equal(keeperArgv(8, "aix"), null);
});
