import assert from "node:assert/strict";
import { test } from "node:test";

import { parseWakeLock, parseWakeState } from "./schema.mjs";
import { DEFAULT_WAKE_CAPS, type WakeCaps } from "./types.mjs";
import {
  afterWake,
  decideWake,
  formatWake,
  WAKE_WINDOW_MS,
  wakeCapsFrom,
  wakeEnabled,
  wakeLimited,
  type WakeFacts,
} from "./wake.mjs";

const T = 1_700_000_000_000;
const caps: WakeCaps = { maxPerHour: 6, maxPerPeer: 3, minGapMs: 60_000 };
const direct = (from: string) => ({ from, to: "me" });
const broadcast = (from: string) => ({ from, to: "*" });
const facts = (over: Partial<WakeFacts> = {}): WakeFacts => ({
  inbound: "accept",
  pending: [direct("peer-a")],
  wakes: [],
  caps,
  now: T,
  ...over,
});

void test("direct mail to an accepting session wakes it, naming the senders", () => {
  assert.deepEqual(
    decideWake(
      facts({
        pending: [direct("peer-a"), direct("peer-b"), direct("peer-a")],
      }),
    ),
    { wake: true, from: ["peer-a", "peer-b"] },
  );
});

void test("hold and refuse never wake; a broadcast alone never wakes", () => {
  assert.equal(decideWake(facts({ inbound: "hold" })).wake, false);
  assert.deepEqual(decideWake(facts({ inbound: "refuse" })), {
    wake: false,
    reason: "inbound",
  });
  assert.deepEqual(decideWake(facts({ pending: [broadcast("peer-a")] })), {
    wake: false,
    reason: "no-direct",
  });
  // A broadcast next to a direct message rides along with the wake the direct one causes.
  assert.deepEqual(
    decideWake(facts({ pending: [broadcast("peer-b"), direct("peer-a")] })),
    { wake: true, from: ["peer-a"] },
  );
});

void test("the gap keeps a burst to one wake and says when the next is allowed", () => {
  const wakes = [{ at: T - 10_000, from: ["peer-a"] }];
  assert.deepEqual(decideWake(facts({ wakes })), {
    wake: false,
    reason: "gap",
    retryAt: T + 50_000,
  });
  assert.equal(decideWake(facts({ wakes, now: T + 50_000 })).wake, true);
});

void test("the hour cap counts a rolling window: the oldest wake leaving it frees one", () => {
  const wakes = Array.from({ length: 6 }, (_, i) => ({
    at: T - WAKE_WINDOW_MS + 1000 + i * 120_000,
    from: [`peer-${String(i)}`],
  }));
  assert.deepEqual(decideWake(facts({ wakes })), {
    wake: false,
    reason: "hour-cap",
  });
  assert.equal(decideWake(facts({ wakes, now: T + 1000 })).wake, true);
});

void test("the peer cap stops one sender (a ping-pong) while another still wakes the session", () => {
  const wakes = [0, 1, 2].map((i) => ({
    at: T - 600_000 + i * 120_000,
    from: ["peer-a"],
  }));
  assert.deepEqual(decideWake(facts({ wakes })), {
    wake: false,
    reason: "peer-cap",
  });
  assert.deepEqual(
    decideWake(facts({ wakes, pending: [direct("peer-a"), direct("peer-b")] })),
    { wake: true, from: ["peer-b"] },
  );
  // Two sessions waking each other: each side's wakes by the other stop at the peer cap, whatever the gap.
  let state = afterWake(null, caps, ["peer-a"], T);
  let now = T;
  let woken = 1;
  for (let i = 0; i < 20; i++) {
    now += caps.minGapMs;
    const verdict = decideWake(facts({ wakes: state.wakes, now }));
    if (verdict.wake) {
      woken += 1;
      state = afterWake(state, caps, verdict.from, now);
    }
  }
  assert.equal(woken, caps.maxPerPeer);
});

void test("caps come from the environment; anything but a whole number keeps the default; off is per process", () => {
  assert.deepEqual(wakeCapsFrom({}), DEFAULT_WAKE_CAPS);
  assert.deepEqual(
    wakeCapsFrom({
      HARNESS_MESH_WAKE_MAX_PER_HOUR: "2",
      HARNESS_MESH_WAKE_MAX_PER_PEER: " 1 ",
      HARNESS_MESH_WAKE_MIN_GAP_S: "0",
    }),
    { maxPerHour: 2, maxPerPeer: 1, minGapMs: 0 },
  );
  for (const bad of ["", "-1", "1.5", "1e3", "0x10", "ten"]) {
    assert.deepEqual(
      wakeCapsFrom({
        HARNESS_MESH_WAKE_MAX_PER_HOUR: bad,
        HARNESS_MESH_WAKE_MIN_GAP_S: bad,
      }),
      DEFAULT_WAKE_CAPS,
      bad,
    );
  }
  assert.deepEqual(
    wakeCapsFrom({
      HARNESS_MESH_WAKE_MAX_PER_HOUR: "999999999",
      HARNESS_MESH_WAKE_MAX_PER_PEER: "999999999",
      HARNESS_MESH_WAKE_MIN_GAP_S: "999999999",
    }),
    { maxPerHour: 1000, maxPerPeer: 1000, minGapMs: 86_400_000 },
    "a huge value is taken as the bound, so the gap always fits a timer",
  );
  assert.equal(
    decideWake(facts({ caps: { ...caps, maxPerHour: 0 } })).wake,
    false,
  );
  assert.equal(wakeEnabled({}), true);
  assert.equal(wakeEnabled({ HARNESS_MESH_WAKE: "OFF" }), false);
  assert.equal(wakeEnabled({ HARNESS_MESH_WAKE: "on" }), true);
});

void test("afterWake keeps only the window; wakeLimited reads the recipient's own caps and ignores the gap", () => {
  const old = { at: T - WAKE_WINDOW_MS - 1, from: ["peer-a"] };
  const state = afterWake(
    { version: 1, caps, wakes: [old] },
    caps,
    ["peer-a"],
    T,
  );
  assert.deepEqual(state.wakes, [{ at: T, from: ["peer-a"] }]);
  assert.equal(wakeLimited(null, "peer-a", T), false);
  assert.equal(wakeLimited(state, "peer-a", T + 1), false);
  const tight = { ...state, caps: { ...caps, maxPerPeer: 1 } };
  assert.equal(wakeLimited(tight, "peer-a", T + 1), true);
  assert.equal(wakeLimited(tight, "peer-b", T + 1), false);
  assert.equal(wakeLimited(tight, "peer-a", T + WAKE_WINDOW_MS), false);
});

void test("wake files are parsed strictly: a malformed one is refused, never trusted", () => {
  const good = { version: 1, caps, wakes: [{ at: T, from: ["peer-a"] }] };
  assert.equal(parseWakeState(good).ok, true);
  for (const bad of [
    null,
    [],
    { ...good, version: 2 },
    { ...good, caps: { ...caps, maxPerHour: -1 } },
    { ...good, caps: { ...caps, minGapMs: 1.5 } },
    { ...good, wakes: "x" },
    { ...good, wakes: [{ at: "now", from: [] }] },
    { ...good, wakes: [{ at: T, from: ["../escape"] }] },
    {
      ...good,
      wakes: Array.from({ length: 1001 }, () => ({ at: T, from: [] })),
    },
  ]) {
    assert.equal(
      parseWakeState(bad).ok,
      false,
      JSON.stringify(bad).slice(0, 80),
    );
  }
  assert.equal(
    parseWakeLock({ version: 1, pid: 42, pidStartedAt: null }).ok,
    true,
  );
  assert.equal(
    parseWakeLock({ version: 1, pid: 0, pidStartedAt: null }).ok,
    false,
  );
  assert.equal(
    parseWakeLock({ version: 1, pid: 42, pidStartedAt: "x" }).ok,
    false,
  );
});

void test("the wake text says the turn has no user request and keeps the peer block as it is", () => {
  assert.equal(formatWake(""), "");
  const text = formatWake("PEER INPUT (mesh): 1 message");
  assert.match(text, /not from the user and implies no user request/);
  assert.ok(text.endsWith("PEER INPUT (mesh): 1 message"));
});
