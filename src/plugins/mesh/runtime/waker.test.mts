import assert from "node:assert/strict";
import { existsSync, readdirSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";

import type { WakeCaps } from "../core/types.mjs";
import { enroll, rig, T0, type Rig } from "./testkit.mjs";
import { Waker, type StopReason, type WakerOptions } from "./waker.mjs";

const caps: WakeCaps = { maxPerHour: 6, maxPerPeer: 3, minGapMs: 60_000 };

/** A watch the test fires by hand, so no test depends on the platform's file events. */
function fakeWatch() {
  const fire: (() => void)[] = [];
  const watch: WakerOptions["watch"] = (_dir, _persistent, onChange) => {
    fire.push(onChange);
    return { close: () => undefined, on: () => undefined };
  };
  return {
    watch,
    fire: () => {
      fire.forEach((f) => {
        f();
      });
    },
  };
}

function setup(r: Rig, over: Partial<WakerOptions> = {}) {
  enroll(r, { id: "claude-me" });
  enroll(r, { id: "claude-peer" });
  enroll(r, { id: "claude-other" });
  const woken: string[] = [];
  const stops: StopReason[] = [];
  const fake = fakeWatch();
  const waker = new Waker({
    mesh: r.mesh,
    store: r.store,
    id: "claude-me",
    caps,
    deliver: (text) => woken.push(text),
    onStop: (reason) => stops.push(reason),
    debounceMs: 5,
    pollMs: 60_000,
    now: () => r.clock.now,
    watch: fake.watch,
    ...over,
  });
  return { waker, woken, stops, fire: fake.fire };
}

void test("a direct message wakes the session once with every pending message; a burst is one wake", async () => {
  const r = rig();
  const { waker, woken, fire } = setup(r);
  waker.start();
  assert.equal(woken.length, 0, "an empty inbox wakes nothing");
  r.mesh.send("claude-peer", "claude-me", "first");
  r.mesh.send("claude-peer", "claude-me", "second");
  r.mesh.broadcast("claude-other", "a broadcast rides along");
  fire();
  fire();
  fire();
  await sleep(30);
  assert.equal(woken.length, 1);
  assert.match(woken[0] ?? "", /PEER INPUT \(mesh\): 3 messages/);
  assert.match(woken[0] ?? "", /not by the user/);
  assert.equal(
    r.store.pending("claude-me").length,
    0,
    "the wake drained the mail",
  );
  assert.deepEqual(r.store.readWake("claude-me")?.wakes, [
    { at: T0, from: ["claude-peer"] },
  ]);
  waker.stop();
  r.cleanup();
});

void test("a broadcast alone does not wake; it waits for the next turn", async () => {
  const r = rig();
  const { waker, woken, fire } = setup(r);
  waker.start();
  r.mesh.broadcast("claude-peer", "news for everyone");
  fire();
  await sleep(20);
  assert.equal(woken.length, 0);
  assert.equal(r.store.pending("claude-me").length, 1);
  waker.stop();
  r.cleanup();
});

void test("mail inside the gap wakes when the gap has passed, without another file event", async () => {
  const r = rig();
  const { waker, woken, fire } = setup(r, {
    caps: { ...caps, minGapMs: 100 },
  });
  waker.start();
  r.mesh.send("claude-peer", "claude-me", "one");
  fire();
  await sleep(20);
  r.mesh.send("claude-peer", "claude-me", "two");
  fire();
  await sleep(20);
  assert.equal(woken.length, 1, "the gap holds the second wake");
  r.clock.now += 200;
  await sleep(200);
  assert.equal(woken.length, 2, "the retry after the gap delivered it");
  assert.match(woken[1] ?? "", /two/);
  waker.stop();
  r.cleanup();
});

void test("hold and refuse never wake; a busy host is looked at again later", async () => {
  const r = rig();
  let idle = false;
  const { waker, woken, fire } = setup(r, { canWake: () => idle });
  waker.start();
  r.mesh.send("claude-peer", "claude-me", "while busy");
  fire();
  await sleep(20);
  assert.equal(woken.length, 0, "a busy host is not woken");
  idle = true;
  waker.check();
  assert.equal(woken.length, 1);
  r.mesh.setInbound("claude-me", "hold");
  r.clock.now += 120_000;
  r.mesh.send("claude-peer", "claude-me", "held");
  waker.check();
  assert.equal(woken.length, 1, "hold never wakes");
  assert.equal(r.store.pending("claude-me").length, 1, "and keeps the mail");
  waker.stop();
  r.cleanup();
});

void test("the session leaving stops the watcher; a once-watcher stops after its wake", async () => {
  const r = rig();
  const gone = setup(r);
  gone.waker.start();
  r.mesh.deregister("claude-me");
  gone.waker.check();
  assert.deepEqual(gone.stops, ["gone"]);
  assert.equal(gone.waker.running, false);

  const r2 = rig();
  const once = setup(r2, { once: true });
  once.waker.start();
  r2.mesh.send("claude-peer", "claude-me", "wake up");
  once.fire();
  await sleep(20);
  assert.deepEqual(once.stops, ["woken"]);
  assert.equal(once.woken.length, 1);
  r.cleanup();
  r2.cleanup();
});

void test("a malformed wake state never blocks a wake and is replaced by a valid one", () => {
  const r = rig();
  const { waker, woken } = setup(r);
  writeFileSync(join(r.store.wakeDir, "claude-me.json"), "{not json");
  r.mesh.send("claude-peer", "claude-me", "hello");
  waker.start();
  assert.equal(woken.length, 1);
  assert.equal(r.store.readWake("claude-me")?.wakes.length, 1);
  waker.stop();
  r.cleanup();
});

void test("the real fs.watch (or the poll behind it) sees a new message file", async () => {
  const r = rig();
  const { waker, woken } = setup(r, { watch: undefined, pollMs: 100 });
  waker.start();
  r.mesh.send("claude-peer", "claude-me", "through the file system");
  for (let i = 0; i < 40 && woken.length === 0; i++) await sleep(25);
  assert.equal(woken.length, 1);
  waker.stop();
  r.cleanup();
});

void test("lock: one live watcher per session; a dead, recycled or malformed holder is replaced; only the owner unlocks", () => {
  const r = rig();
  enroll(r, { id: "claude-me" });
  const alive = new Set([111]);
  const live = (lock: { pid: number }) => alive.has(lock.pid);
  const lock = (pid: number) => ({
    version: 1 as const,
    pid,
    pidStartedAt: null,
  });
  assert.equal(r.store.lockWake("claude-me", lock(111), live), true);
  assert.equal(
    r.store.lockWake("claude-me", lock(222), live),
    false,
    "a live holder keeps it",
  );
  r.store.unlockWake("claude-me", 222);
  assert.equal(
    r.store.readLock("claude-me")?.pid,
    111,
    "only the owner unlocks",
  );
  alive.delete(111);
  assert.equal(
    r.store.lockWake("claude-me", lock(222), live),
    true,
    "a dead holder is stale",
  );
  writeFileSync(join(r.store.wakeDir, "claude-me.lock"), "garbage");
  assert.equal(
    r.store.lockWake("claude-me", lock(333), live),
    true,
    "a malformed lock is stale",
  );
  r.store.unlockWake("claude-me", 333);
  assert.equal(r.store.readLock("claude-me"), null);
  assert.deepEqual(
    readdirSync(r.store.wakeDir).filter((f) => f.startsWith(".tmp-")),
    [],
    "no temp file is left behind",
  );
  r.cleanup();
});

void test("wake files go with the session, and the sweep removes an orphan's once it is old", () => {
  const r = rig();
  enroll(r, { id: "claude-me" });
  r.store.writeWake("claude-me", { version: 1, caps, wakes: [] });
  r.store.lockWake(
    "claude-me",
    { version: 1, pid: 1, pidStartedAt: null },
    () => true,
  );
  r.mesh.deregister("claude-me");
  assert.deepEqual(readdirSync(r.store.wakeDir), []);
  const orphan = join(r.store.wakeDir, "claude-gone.json");
  writeFileSync(orphan, "{}");
  r.mesh.sweep();
  assert.equal(existsSync(orphan), true, "a fresh orphan has a grace period");
  const old = (T0 - 120_000) / 1000;
  utimesSync(orphan, old, old);
  r.mesh.sweep();
  assert.equal(existsSync(orphan), false);
  r.cleanup();
});

void test("send tells the sender when the recipient's wake caps are spent for it", () => {
  const r = rig();
  enroll(r, { id: "claude-me" });
  enroll(r, { id: "claude-peer" });
  const first = r.mesh.send("claude-peer", "claude-me", "hi");
  assert.equal(first.ok && first.wakeLimited, false);
  r.store.writeWake("claude-me", {
    version: 1,
    caps: { ...caps, maxPerPeer: 1 },
    wakes: [{ at: T0 - 1000, from: ["claude-peer"] }],
  });
  const second = r.mesh.send("claude-peer", "claude-me", "again");
  assert.equal(second.ok && second.wakeLimited, true);
  r.cleanup();
});

// xfail (review round 1): two watchers that both judge the same stale lock stale must not both end up holding it.
// B takes the lock between A's read of the stale holder and A's removal of it; A then removes B's live lock.
void test(
  "lock: a stale holder replaced by two racing watchers leaves one holder",
  { todo: "xfail: lockWake removes a live lock another watcher just took" },
  () => {
    const r = rig();
    enroll(r, { id: "claude-me" });
    const stale = { version: 1 as const, pid: 111, pidStartedAt: null };
    const a = { version: 1 as const, pid: 222, pidStartedAt: null };
    const b = { version: 1 as const, pid: 333, pidStartedAt: null };
    assert.equal(
      r.store.lockWake("claude-me", stale, () => true),
      true,
    );
    let raced = false;
    const aTook = r.store.lockWake("claude-me", a, (lock) => {
      if (lock.pid === stale.pid && !raced) {
        raced = true;
        r.store.lockWake("claude-me", b, (l) => l.pid !== stale.pid);
      }
      return lock.pid !== stale.pid;
    });
    assert.equal(r.store.readLock("claude-me")?.pid, b.pid);
    assert.equal(aTook, false, "A must see B's live lock and leave");
    r.cleanup();
  },
);

// xfail (review round 1): a gap cap too large for a timer (HARNESS_MESH_WAKE_MIN_GAP_S=999999999) makes the retry
// delay overflow setTimeout's 2^31-1 ms limit, which Node turns into 1 ms: a retry loop that spins.
void test(
  "a retry after a very long gap is scheduled within what a timer can hold",
  { todo: "xfail: Waker.later does not clamp the delay" },
  () => {
    const r = rig();
    const delays: number[] = [];
    const real = globalThis.setTimeout;
    globalThis.setTimeout = ((
      fn: () => void,
      ms?: number,
      ...rest: unknown[]
    ) => {
      delays.push(ms ?? 0);
      return real(fn, ms, ...rest);
    }) as typeof setTimeout;
    try {
      const { waker } = setup(r, {
        caps: { ...caps, minGapMs: 999_999_999_000 },
      });
      r.store.writeWake("claude-me", {
        version: 1,
        caps,
        wakes: [{ at: T0 - 1000, from: ["claude-other"] }],
      });
      r.mesh.send("claude-peer", "claude-me", "inside the gap");
      waker.start();
      waker.stop();
    } finally {
      globalThis.setTimeout = real;
    }
    assert.ok(delays.length > 0, "a retry was scheduled");
    assert.ok(
      Math.max(...delays) <= 2 ** 31 - 1,
      `delay ${String(Math.max(...delays))}`,
    );
    r.cleanup();
  },
);
