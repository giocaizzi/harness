import { test } from "node:test";
import assert from "node:assert/strict";
import {
  EMPTY_STREAK,
  isRateLimit,
  onFailure,
  pollDelayMs,
  quotaLow,
  type Streak,
} from "./schedule.mjs";

void test("the poll gap is 3 s for the first minute, then the interval", () => {
  assert.equal(pollDelayMs(0, 15, false), 3000);
  assert.equal(pollDelayMs(59_999, 15, false), 3000);
  assert.equal(pollDelayMs(60_000, 15, false), 15_000);
  assert.equal(pollDelayMs(60_000, 120, false), 120_000);
});

void test("a low quota stretches the slow gap to 60 s, never shortens it", () => {
  assert.equal(pollDelayMs(90_000, 15, true), 60_000);
  assert.equal(pollDelayMs(90_000, 120, true), 120_000);
  assert.equal(pollDelayMs(10_000, 15, true), 3000);
});

void test("the quota is low below 500 remaining calls", () => {
  assert.deepEqual([499, 500, undefined].map(quotaLow), [true, false, false]);
});

void test("rate-limit errors are recognised", () => {
  for (const msg of [
    "API rate limit exceeded",
    "gh: HTTP 429",
    "You have triggered an abuse detection mechanism",
  ]) {
    assert.ok(isRateLimit(msg), msg);
  }
  assert.ok(!isRateLimit("HTTP 404: Not Found"));
});

function feed(errors: string[]): string[] {
  let streak: Streak = EMPTY_STREAK;
  const reactions: string[] = [];
  for (const e of errors) {
    const r = onFailure(streak, e);
    streak = r.streak;
    reactions.push(r.reaction);
  }
  return reactions;
}

void test("three failures in a row end the watch", () => {
  assert.deepEqual(feed(["boom", "boom", "boom"]), ["retry", "retry", "exit"]);
});

void test("rate-limit errors back off without counting, up to 5 in a row, the 6th counts", () => {
  const limited = "API rate limit exceeded";
  assert.deepEqual(
    feed(Array<string>(5).fill(limited)),
    Array<string>(5).fill("backoff"),
  );
  assert.deepEqual(feed(Array<string>(8).fill(limited)), [
    ...Array<string>(5).fill("backoff"),
    "retry",
    "retry",
    "exit",
  ]);
});

void test("another error between rate-limit errors starts their count again", () => {
  const limited = "HTTP 429";
  assert.deepEqual(feed([...Array<string>(5).fill(limited), "boom", limited]), [
    ...Array<string>(5).fill("backoff"),
    "retry",
    "backoff",
  ]);
});
