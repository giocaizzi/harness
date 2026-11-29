import assert from "node:assert/strict";
import { test } from "node:test";

import { workFacts } from "./git.mjs";
import { meshDir } from "./paths.mjs";
import { ancestors, harnessPid, makeProbe, type Run } from "./process.mjs";

/** A runner over a table of `ps` answers: ppid and comm by pid. */
const ps =
  (
    table: Record<number, { ppid: number; comm: string; etime?: string }>,
  ): Run =>
  (command, args) => {
    if (command !== "ps") return null;
    const pid = Number(args[args.length - 1]);
    const row = table[pid];
    if (row === undefined) return null;
    if (args.includes("ppid=")) return `${String(row.ppid)}\n`;
    if (args.includes("comm=")) return `${row.comm}\n`;
    return row.etime === undefined ? null : `${row.etime}\n`;
  };

void test("probe: this process is alive with a start time derived from etime; a dead pid is not", () => {
  const now = 1_700_000_000_000;
  const probe = makeProbe(
    ps({ [process.pid]: { ppid: 1, comm: "node", etime: "01:00" } }),
    () => now,
  );
  assert.deepEqual(probe(process.pid), {
    alive: true,
    startedAt: now - 60_000,
  });
  assert.deepEqual(makeProbe(ps({}), () => now)(2_147_483_000), {
    alive: false,
    startedAt: null,
  });
  assert.deepEqual(makeProbe(ps({}), () => now)(process.pid), {
    alive: true,
    startedAt: null,
  });
  assert.deepEqual(makeProbe(ps({}), () => now, "win32")(process.pid), {
    alive: true,
    startedAt: null,
  });
});

void test("ancestors walk up to init and stop on a cycle or a missing answer", () => {
  const run = ps({
    30: { ppid: 20, comm: "node" },
    20: { ppid: 10, comm: "zsh" },
    10: { ppid: 1, comm: "claude" },
  });
  assert.deepEqual(ancestors(30, run), [30, 20, 10]);
  assert.deepEqual(ancestors(30, ps({ 30: { ppid: 30, comm: "x" } })), [30]);
  assert.deepEqual(ancestors(7, ps({})), [7]);
  assert.deepEqual(ancestors(30, run, "win32"), [30]);
});

void test("harnessPid skips the shell a hook was started through, and nothing else", () => {
  const run = ps({
    20: { ppid: 10, comm: "/bin/zsh" },
    10: { ppid: 1, comm: "claude" },
    11: { ppid: 1, comm: "node" },
  });
  assert.equal(harnessPid(20, run), 10);
  assert.equal(harnessPid(10, run), 10);
  assert.equal(harnessPid(11, run), 11);
  assert.equal(harnessPid(99, ps({})), 99);
  assert.equal(harnessPid(20, run, "win32"), 20);
});

void test("workFacts: toplevel and branch from git, a detached head or no repo is null", () => {
  const git =
    (top: string | null, head: string): Run =>
    (_c, args) =>
      args.includes("--show-toplevel") ? top : head;
  assert.deepEqual(
    workFacts("/nonexistent/a", git("/nonexistent\n", "main\n")),
    { cwd: "/nonexistent/a", repo: "/nonexistent", branch: "main" },
  );
  assert.equal(
    workFacts("/nonexistent/a", git("/nonexistent", "HEAD")).branch,
    null,
  );
  assert.deepEqual(workFacts("/nonexistent/a", git(null, "")), {
    cwd: "/nonexistent/a",
    repo: null,
    branch: null,
  });
});

void test("meshDir: override, XDG state, home fallback, Windows local app data", () => {
  const facts = (
    env: NodeJS.ProcessEnv,
    platform: NodeJS.Platform = "linux",
  ) => ({ env, platform, home: "/home/u" });
  assert.equal(meshDir(facts({ HARNESS_MESH_DIR: "/x/y" })), "/x/y");
  assert.equal(meshDir(facts({ XDG_STATE_HOME: "/s" })), "/s/harness/mesh");
  assert.equal(meshDir(facts({})), "/home/u/.local/state/harness/mesh");
  assert.equal(
    meshDir(facts({ XDG_STATE_HOME: "" })),
    "/home/u/.local/state/harness/mesh",
  );
  assert.match(
    meshDir(facts({ LOCALAPPDATA: "C:\\L" }, "win32")),
    /C:\\L[\\/]harness[\\/]mesh$/,
  );
  assert.match(
    meshDir(facts({}, "win32")),
    /AppData[\\/]Local[\\/]harness[\\/]mesh$/,
  );
});
