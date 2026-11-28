import assert from "node:assert/strict";
import { test } from "node:test";
import { usageLevel, evaluateSpawn, throttleMode } from "./engine.mjs";
import { rules } from "./rules.mjs";

function defined<T>(value: T | undefined | null): T {
  if (value === undefined || value === null)
    throw new Error("Missing expected value");
  return value;
}

void test("usage levels and spawn throttling", () => {
  assert.equal(usageLevel(10, rules), "ok");
  assert.equal(usageLevel(75, rules), "warn");
  assert.equal(usageLevel(95, rules), "throttle");
  assert.equal(usageLevel(undefined, rules), "unknown");
  assert.equal(evaluateSpawn({ usagePercent: 75, rules }).action, "allow");
  const d = evaluateSpawn({
    usagePercent: 95,
    resetsAt: "2030-01-01T00:00:00Z",
    mode: "deny",
    rules,
  });
  assert.equal(d.action, "deny");
  assert.match(defined(d.reason), /95%/);
  assert.match(defined(d.reason), /resets/);
  assert.doesNotMatch(
    defined(evaluateSpawn({ usagePercent: 95, mode: "deny", rules }).reason),
    /resets/,
  );
});

void test("the throttle mode decides the spawn at the throttle level, warn by default", () => {
  assert.equal(throttleMode(undefined, rules), "warn");
  assert.equal(throttleMode(" ASK ", rules), "ask");
  assert.equal(throttleMode("bogus", rules), "warn");
  assert.equal(evaluateSpawn({ usagePercent: 95, rules }).action, "warn");
  for (const mode of ["warn", "ask", "deny"])
    assert.equal(evaluateSpawn({ usagePercent: 95, mode, rules }).action, mode);
  assert.equal(
    evaluateSpawn({ usagePercent: 95, mode: "off", rules }).action,
    "allow",
  );
  assert.equal(
    evaluateSpawn({ usagePercent: 75, mode: "deny", rules }).action,
    "allow",
  );
  assert.match(
    defined(evaluateSpawn({ usagePercent: 95, rules }).reason),
    /95%/,
  );
});
