import { test } from "node:test";
import assert from "node:assert/strict";
import type { Config } from "../core/args.mjs";
import { drive, harness, type Harness } from "./fakes.mjs";
import { REVIEW_EVENTS } from "./review.mjs";
import { watch } from "./watch.mjs";

const URL = "https://github.com/acme/app/pull/12";

const config = (over: Partial<Config> = {}): Config => ({
  target: { mode: "review", pr: "12" },
  interval: 5,
  timeout: 20,
  tail: 15,
  ...over,
});

const old = {
  id: "R1",
  author: { login: "bob" },
  state: "COMMENTED",
  body: "",
};
const fresh = (state: string, body = ""): object => ({
  id: "R2",
  author: { login: "alice" },
  state,
  body,
});

interface Scene {
  /** The nth `gh pr view` answer (the last one repeats): its state and reviews. */
  views: { state?: string; reviews?: object[]; fail?: boolean }[];
  noListen?: boolean;
  hangListen?: boolean;
}

function setup(scene: Scene): Harness {
  let views = 0;
  return harness((args, n) => {
    if (args[1] === "view") {
      const v = scene.views[Math.min(views++, scene.views.length - 1)];
      if (!v || v.fail) return { code: 1, stderr: "boom" };
      return {
        stdout: JSON.stringify({
          state: v.state ?? "OPEN",
          url: URL,
          reviews: v.reviews ?? [],
        }),
      };
    }
    if (args[0] === "event") {
      if (scene.noListen) return { code: 1, stderr: "unknown command" };
      if (scene.hangListen) return { hang: true };
      return {
        code: 8,
        delay: Number(args[args.indexOf("--timeout") + 1]) * 1000,
      };
    }
    throw new Error(`unscripted call ${String(n)}: ${args.join(" ")}`);
  });
}
const go = (h: Harness, c: Config = config()): Promise<number> =>
  drive(h.clock, watch(h.deps, c));

void test("a new approval ends the watch with 0, its line and its body", async () => {
  const h = setup({
    views: [
      { reviews: [old] },
      { reviews: [old, fresh("APPROVED", "ok\nnice")] },
    ],
  });
  assert.equal(await go(h), 0);
  assert.deepEqual(h.out, [
    "PR 12: approved review by alice",
    "  ok",
    "  nice",
  ]);
  const listen = h.gh.calls.find((c) => c.args[0] === "event");
  assert.equal(listen?.args[listen.args.indexOf("--event") + 1], REVIEW_EVENTS);
});

void test("a new review asking for changes exits 3", async () => {
  const h = setup({
    views: [{}, { reviews: [fresh("CHANGES_REQUESTED", "no")] }],
  });
  assert.equal(await go(h), 3);
  assert.deepEqual(h.out, ["PR 12: changes requested review by alice", "  no"]);
});

void test("a review that was there at the start is ignored", async () => {
  const h = setup({ views: [{ reviews: [old] }] });
  assert.equal(await go(h), 124);
  assert.deepEqual(h.out, ["PR 12: no new review in 20s"]);
});

void test("a pending review is ignored", async () => {
  const h = setup({ views: [{}, { reviews: [fresh("PENDING")] }] });
  assert.equal(await go(h), 124);
});

// x-fail (review of #487): the baseline takes every id, PENDING ones too, so a review that was pending at the start
// (only its author sees it: the same account as the waiter) and is submitted during the watch is never reported.
void test(
  "a review pending at the start and submitted during the watch ends it",
  { todo: "baseline must skip PENDING reviews" },
  async () => {
    const h = setup({
      views: [
        { reviews: [fresh("PENDING")] },
        { reviews: [fresh("CHANGES_REQUESTED", "no")] },
      ],
    });
    assert.equal(await go(h), 3);
  },
);

void test("the PR closed during the wait exits 1", async () => {
  const h = setup({ views: [{}, { state: "CLOSED" }] });
  assert.equal(await go(h), 1);
  assert.deepEqual(h.out, [
    "PR 12 closed without merging: no review to wait for",
  ]);
});

void test("a PR already merged at the start exits 1 without listening", async () => {
  const h = setup({ views: [{ state: "MERGED" }] });
  assert.equal(await go(h), 1);
  assert.deepEqual(h.out, ["PR 12 merged: no review to wait for"]);
  assert.deepEqual(h.gh.matching("event"), []);
});

void test("without the listener it polls, saying so once", async () => {
  const h = setup({
    views: [{}, {}, { reviews: [fresh("COMMENTED")] }],
    noListen: true,
  });
  assert.equal(await go(h), 0);
  assert.deepEqual(h.err, [
    "forge-watch: gh event listen unavailable (unknown command), polling every 5s",
  ]);
  assert.equal(h.gh.matching("event").length, 1);
});

void test("the deadline exits 124", async () => {
  const h = setup({ views: [{}] });
  assert.equal(await go(h), 124);
  assert.deepEqual(h.out, ["PR 12: no new review in 20s"]);
});

void test("a hung listener names itself in the timeout line", async () => {
  const h = setup({ views: [{}], hangListen: true });
  assert.equal(await go(h), 124);
  assert.deepEqual(h.out, [
    "PR 12: no new review in 20s (gh event listen did not return)",
  ]);
});

void test("three failed views in a row exit 5", async () => {
  const h = setup({ views: [{ fail: true }], noListen: true });
  assert.equal(await go(h), 5);
  assert.deepEqual(h.err.slice(0, 2), [
    "forge-watch: gh pr view 12 failed 3 times in a row:",
    "boom",
  ]);
});
