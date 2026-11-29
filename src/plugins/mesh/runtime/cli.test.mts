import assert from "node:assert/strict";
import { test } from "node:test";

import { runCli, type CliContext } from "./cli.mjs";
import { enroll, rig, type Rig } from "./testkit.mjs";

function setup(): {
  r: Rig;
  as: (pid: number, stdin?: string, env?: NodeJS.ProcessEnv) => CliContext;
} {
  const r = rig("mesh");
  enroll(r, { id: "claude-a", pid: 100 });
  enroll(r, { id: "omp-b", pid: 200, harness: "omp" });
  return {
    r,
    as: (pid, stdin = "", env = {}) => ({
      mesh: r.mesh,
      ancestors: [9999, pid, 1],
      env,
      stdin: () => stdin,
    }),
  };
}

void test("list shows live sessions and marks the caller; --json carries the same", () => {
  const { r, as } = setup();
  const text = runCli(["list"], as(100));
  assert.equal(text.code, 0);
  assert.match(text.out, /claude-a .*\[you\]/);
  assert.match(text.out, /omp-b/);
  const json = JSON.parse(runCli(["list", "--json"], as(100)).out) as {
    id: string;
    self: boolean;
  }[];
  assert.deepEqual(
    json.map((p) => [p.id, p.self]),
    [
      ["claude-a", true],
      ["omp-b", false],
    ],
  );
  assert.equal(
    runCli(["list"], as(5)).code,
    0,
    "list works from outside a session",
  );
  r.cleanup();
});

void test("me finds the session by the nearest ancestor pid, --as and the environment override it, a stranger is told why", () => {
  const { r, as } = setup();
  assert.match(runCli(["me"], as(200)).out, /^omp-b "omp-app"/);
  assert.match(runCli(["me", "--as", "claude-a"], as(200)).out, /^claude-a/);
  assert.match(
    runCli(["me"], as(200, "", { HARNESS_MESH_SESSION: "claude-a" })).out,
    /^claude-a/,
  );
  const stranger = runCli(["me"], as(555));
  assert.equal(stranger.code, 1);
  assert.match(stranger.err, /not inside a registered session/);
  assert.match(
    runCli(["me", "--as", "nope"], as(100)).err,
    /no live session nope/,
  );
  r.cleanup();
});

void test("two sessions in one process are ambiguous until --as picks one", () => {
  const { r, as } = setup();
  enroll(r, { id: "claude-z", pid: 100 });
  const res = runCli(["me"], as(100));
  assert.equal(res.code, 1);
  assert.match(res.err, /claude-a, claude-z.*--as/);
  assert.match(runCli(["me", "--as", "claude-z"], as(100)).out, /^claude-z/);
  r.cleanup();
});

void test("send: delivers, reads from stdin for `-`, and explains each refusal", () => {
  const { r, as } = setup();
  const ok = runCli(["send", "omp-b", "hello", "there"], as(100));
  assert.equal(ok.code, 0);
  assert.match(ok.out, /^sent to omp-b "omp-app"/);
  assert.equal(runCli(["send", "omp-b", "-"], as(100, "from stdin")).code, 0);
  const mail = runCli(["read"], as(200));
  assert.match(mail.out, /hello there/);
  assert.match(mail.out, /from stdin/);
  assert.match(
    runCli(["send", "ghost", "x"], as(100)).err,
    /no live session matches/,
  );
  assert.match(
    runCli(["send", "claude-a", "x"], as(100)).err,
    /that is this session/,
  );
  assert.equal(runCli(["send", "omp-b"], as(100)).code, 2);
  const json = runCli(["send", "ghost", "x", "--json"], as(100));
  assert.deepEqual(JSON.parse(json.out), { ok: false, reason: "no-target" });
  r.mesh.setInbound("omp-b", "refuse");
  assert.match(
    runCli(["send", "omp-b", "x"], as(100)).err,
    /refuses peer mail/,
  );
  r.cleanup();
});

void test("broadcast: repo by default, --all and --topic as asked, with the recipients listed", () => {
  const { r, as } = setup();
  enroll(r, {
    id: "pi-c",
    pid: 300,
    harness: "pi",
    repo: "/work/lib",
    cwd: "/work/lib",
  });
  const repo = runCli(["broadcast", "ping"], as(100));
  assert.match(
    repo.out,
    /broadcast repo:\/work\/app: sent to 1 session\n {2}omp-b/,
  );
  const all = JSON.parse(
    runCli(["broadcast", "ping", "--all", "--json"], as(100)).out,
  ) as { filter: string; sent: { id: string }[] };
  assert.deepEqual(
    [all.filter, all.sent.map((s) => s.id)],
    ["*", ["omp-b", "pi-c"]],
  );
  const topic = JSON.parse(
    runCli(["broadcast", "ping", "--topic", "harness:pi", "--json"], as(100))
      .out,
  ) as { sent: { id: string }[] };
  assert.deepEqual(
    topic.sent.map((s) => s.id),
    ["pi-c"],
  );
  assert.equal(runCli(["broadcast"], as(100)).code, 2);
  r.cleanup();
});

void test("read, rename, inbound and sweep", () => {
  const { r, as } = setup();
  assert.equal(runCli(["read"], as(100)).out, "no messages\n");
  assert.match(runCli(["rename", "Boss"], as(100)).out, /renamed to boss/);
  assert.match(runCli(["rename", "bad name"], as(100)).err, /1-48 characters/);
  assert.equal(runCli(["rename"], as(100)).code, 2);
  assert.match(runCli(["inbound", "hold"], as(100)).out, /inbound: hold/);
  assert.equal(runCli(["inbound", "maybe"], as(100)).code, 2);
  assert.match(runCli(["me"], as(100)).out, /inbound: hold/);
  r.procs.delete(200);
  assert.equal(runCli(["sweep"], as(100)).out, "removed omp-b\n");
  assert.equal(runCli(["sweep"], as(100)).out, "nothing to remove\n");
  r.cleanup();
});

void test("usage: no command is a usage error, help prints it, an unknown command fails", () => {
  const { r, as } = setup();
  assert.equal(runCli([], as(100)).code, 2);
  assert.match(runCli(["help"], as(100)).out, /usage: mesh/);
  assert.equal(runCli(["frobnicate"], as(100)).code, 2);
  r.cleanup();
});
