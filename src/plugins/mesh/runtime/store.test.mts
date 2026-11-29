import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import {
  DEFAULT_LIMITS,
  type MeshMessage,
  type SessionEntry,
} from "../core/types.mjs";
import { MeshStore } from "./store.mjs";

const entry = (id: string, over: Partial<SessionEntry> = {}): SessionEntry => ({
  version: 1,
  id,
  name: id,
  harness: "claude",
  pid: 1,
  pidStartedAt: null,
  cwd: "/w",
  repo: "/w",
  worktree: null,
  branch: null,
  startedAt: 1,
  updatedAt: 1,
  inbound: "accept",
  ...over,
});
const msg = (
  from: string,
  to: string,
  sentAt: number,
  text = "hi",
): MeshMessage => ({
  version: 1,
  messageId: `${from}-${String(sentAt)}`,
  role: "agent",
  parts: [{ text }],
  from,
  to,
  topic: "direct",
  sentAt,
});

function open(
  now = (): number => 2_000_000_000_000,
  limits = DEFAULT_LIMITS,
): { store: MeshStore; dir: string } {
  const dir = mkdtempSync(join(tmpdir(), "mesh-store-"));
  const opened = MeshStore.open(join(dir, "m"), { now, limits });
  if (!opened.ok) throw new Error(opened.reason);
  return { store: opened.value, dir };
}

void test("open creates a private directory and refuses a link, a file and a foreign owner", () => {
  const { store, dir } = open();
  if (process.platform !== "win32")
    assert.equal(statSync(store.root).mode & 0o077, 0);
  const real = join(dir, "real");
  mkdirSync(real);
  symlinkSync(real, join(dir, "link"));
  assert.deepEqual(MeshStore.open(join(dir, "link")), {
    ok: false,
    reason: "unsafe-dir",
    detail: `${join(dir, "link")} is not a plain directory`,
  });
  writeFileSync(join(dir, "file"), "");
  assert.equal(MeshStore.open(join(dir, "file")).ok, false);
  if (process.platform !== "win32") {
    const foreign = MeshStore.open(join(dir, "m"), {
      uid: (process.getuid?.() ?? 0) + 1,
    });
    assert.equal(!foreign.ok && foreign.reason, "unsafe-dir");
  }
  rmSync(dir, { recursive: true });
});

void test(
  "open tightens a directory made group-readable",
  { skip: process.platform === "win32" },
  () => {
    const dir = mkdtempSync(join(tmpdir(), "mesh-store-"));
    const root = join(dir, "m");
    mkdirSync(root, { mode: 0o755 });
    assert.ok(MeshStore.open(root).ok);
    assert.equal(statSync(root).mode & 0o077, 0);
    rmSync(dir, { recursive: true });
  },
);

void test("entries round-trip, a malformed or foreign file is skipped, and no temp file is left behind", () => {
  const { store, dir } = open();
  store.writeEntry(entry("a-1", { startedAt: 5 }));
  store.writeEntry(entry("b-2", { startedAt: 3 }));
  writeFileSync(join(store.sessionsDir, "bad-3.json"), "{not json");
  writeFileSync(
    join(store.sessionsDir, "wrong-4.json"),
    JSON.stringify({ ...entry("wrong-4"), pid: "x" }),
  );
  assert.deepEqual(
    store.entries().map((e) => e.id),
    ["b-2", "a-1"],
  );
  assert.equal(store.readEntry("zzz"), null);
  assert.deepEqual(
    readdirSync(store.sessionsDir).filter((n) => n.startsWith(".")),
    [],
  );
  rmSync(dir, { recursive: true });
});

void test("concurrent writers of one entry leave one whole file", async () => {
  const { store, dir } = open();
  await Promise.all(
    Array.from({ length: 40 }, (_, i) =>
      Promise.resolve().then(() => {
        store.writeEntry(entry("a-1", { updatedAt: i }));
      }),
    ),
  );
  assert.equal(store.entries().length, 1);
  assert.deepEqual(readdirSync(store.sessionsDir), ["a-1.json"]);
  rmSync(dir, { recursive: true });
});

void test("deliver then drain: oldest first, each message once, the inbox emptied", () => {
  const { store, dir } = open();
  store.writeEntry(entry("to-1"));
  assert.ok(
    store.deliver(
      "to-1",
      msg("f-1", "to-1", 1_700_000_000_002, "second"),
      "0002",
    ).ok,
  );
  assert.ok(
    store.deliver(
      "to-1",
      msg("f-1", "to-1", 1_700_000_000_001, "first"),
      "0001",
    ).ok,
  );
  assert.equal(store.pending("to-1").length, 2);
  const drained = store.drain("to-1");
  assert.deepEqual(
    drained.messages.map((m) => m.parts[0]?.text),
    ["first", "second"],
  );
  assert.equal(drained.remaining, 0);
  assert.deepEqual(store.drain("to-1").messages, []);
  rmSync(dir, { recursive: true });
});

void test("deliver refuses a recipient that left, an empty body, an oversize body and a flooding sender", () => {
  const limits = { ...DEFAULT_LIMITS, maxTextChars: 5, maxPerSender: 2 };
  const { store, dir } = open(() => 1_700_000_000_100, limits);
  assert.deepEqual(store.deliver("nobody", msg("f", "nobody", 1), "0001"), {
    ok: false,
    reason: "gone",
  });
  store.writeEntry(entry("to-1"));
  assert.equal(
    store.deliver("to-1", msg("f-1", "to-1", 1_700_000_000_000, " "), "0001")
      .ok,
    false,
  );
  assert.deepEqual(
    store.deliver(
      "to-1",
      msg("f-1", "to-1", 1_700_000_000_000, "toolong"),
      "0002",
    ),
    { ok: false, reason: "too-long" },
  );
  assert.ok(
    store.deliver("to-1", msg("f-1", "to-1", 1_700_000_000_001, "a"), "0003")
      .ok,
  );
  assert.ok(
    store.deliver("to-1", msg("f-1", "to-1", 1_700_000_000_002, "b"), "0004")
      .ok,
  );
  assert.deepEqual(
    store.deliver("to-1", msg("f-1", "to-1", 1_700_000_000_003, "c"), "0005"),
    { ok: false, reason: "rate-limited" },
  );
  assert.ok(
    store.deliver("to-1", msg("f-2", "to-1", 1_700_000_000_004, "d"), "0006")
      .ok,
    "another sender is not limited",
  );
  rmSync(dir, { recursive: true });
});

void test("a full inbox drops its oldest message, and a drain delivers inside its budget and keeps the rest", () => {
  const limits = {
    ...DEFAULT_LIMITS,
    maxInbox: 3,
    maxPerSender: 99,
    maxDeliverMessages: 2,
  };
  const { store, dir } = open(() => 1_700_000_000_100, limits);
  store.writeEntry(entry("to-1"));
  for (let i = 1; i <= 5; i++)
    store.deliver(
      "to-1",
      msg("f", "to-1", 1_700_000_000_000 + i, `m${String(i)}`),
      `000${String(i)}`,
    );
  assert.equal(store.pending("to-1").length, 3);
  const first = store.drain("to-1");
  assert.deepEqual(
    first.messages.map((m) => m.parts[0]?.text),
    ["m3", "m4"],
  );
  assert.equal(first.remaining, 1);
  assert.deepEqual(
    store.drain("to-1").messages.map((m) => m.parts[0]?.text),
    ["m5"],
  );
  rmSync(dir, { recursive: true });
});

void test("a poisoned inbox file (malformed, oversize, wrong schema) is removed unread and never blocks the queue", () => {
  const { store, dir } = open();
  store.writeEntry(entry("to-1"));
  const inbox = join(store.inboxDir, "to-1");
  mkdirSync(inbox, { recursive: true });
  writeFileSync(join(inbox, "1700000000000-0001-f-1.json"), "{{{");
  writeFileSync(join(inbox, "1700000000001-0002-f-1.json"), "x".repeat(70_000));
  writeFileSync(
    join(inbox, "1700000000002-0003-f-1.json"),
    JSON.stringify({ hello: 1 }),
  );
  store.deliver("to-1", msg("f-1", "to-1", 1_700_000_000_003, "real"), "0004");
  assert.deepEqual(
    store.drain("to-1").messages.map((m) => m.parts[0]?.text),
    ["real"],
  );
  assert.deepEqual(readdirSync(inbox), []);
  rmSync(dir, { recursive: true });
});

void test(
  "a symlinked message file is not followed",
  { skip: process.platform === "win32" },
  () => {
    const { store, dir } = open();
    store.writeEntry(entry("to-1"));
    const inbox = join(store.inboxDir, "to-1");
    mkdirSync(inbox, { recursive: true });
    const secret = join(dir, "secret.json");
    writeFileSync(secret, JSON.stringify(msg("f-1", "to-1", 1)));
    symlinkSync(secret, join(inbox, "1700000000000-0001-f-1.json"));
    assert.deepEqual(store.drain("to-1").messages, []);
    assert.ok(existsSync(secret));
    rmSync(dir, { recursive: true });
  },
);

void test("sweep removes dead sessions with their inboxes, orphan inboxes and old stray files; live sessions stay", () => {
  let now = 1_700_000_000_000;
  const { store, dir } = open(() => now);
  store.writeEntry(entry("live-1"));
  store.writeEntry(entry("dead-2"));
  store.deliver("dead-2", msg("live-1", "dead-2", now, "x"), "0001");
  mkdirSync(join(store.inboxDir, "orphan-3"));
  const stray = join(store.sessionsDir, ".tmp-1-abcd");
  writeFileSync(stray, "x");
  const old = new Date(now - 120_000);
  utimesSync(stray, old, old);
  utimesSync(join(store.inboxDir, "orphan-3"), old, old);
  now += 1000;
  assert.deepEqual(
    store.sweep((e) => e.id === "live-1"),
    ["dead-2"],
  );
  assert.deepEqual(readdirSync(store.sessionsDir), ["live-1.json"]);
  assert.deepEqual(readdirSync(store.inboxDir), []);
  rmSync(dir, { recursive: true });
});

void test("removeSession and discard", () => {
  const { store, dir } = open();
  store.writeEntry(entry("a-1"));
  store.deliver("a-1", msg("f", "a-1", 1_700_000_000_000), "0001");
  assert.equal(store.discard("a-1"), 1);
  store.deliver("a-1", msg("f", "a-1", 1_700_000_000_001), "0002");
  store.removeSession("a-1");
  assert.equal(store.readEntry("a-1"), null);
  assert.equal(existsSync(join(store.inboxDir, "a-1")), false);
  rmSync(dir, { recursive: true });
});
