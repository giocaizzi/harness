import { test } from "node:test";
import assert from "node:assert/strict";
import { asyncAction, parseAsync } from "./async.mjs";

const body = (v: unknown): string => JSON.stringify(v);
const action = (v: unknown) => asyncAction(parseAsync(body(v)));

void test("pending keeps its uuid, enqueued and merged end the wait", () => {
  assert.deepEqual(
    action({
      status: "pending",
      details: { message: "Merge requested", uuid: "u1" },
    }),
    { kind: "pending", uuid: "u1" },
  );
  assert.deepEqual(
    action({ status: "enqueued", details: { message: "Added" } }),
    {
      kind: "enqueued",
    },
  );
  assert.deepEqual(action({ status: "merged", details: { sha: "abc" } }), {
    kind: "merged",
    sha: "abc",
  });
});

void test("a body with a uuid and no status is a pending request (a 409 names the one already pending)", () => {
  assert.deepEqual(
    action({
      message: "A merge request is already pending",
      details: { uuid: "u9" },
    }),
    { kind: "pending", uuid: "u9" },
  );
  assert.deepEqual(action({ uuid: "u8" }), { kind: "pending", uuid: "u8" });
});

void test("failed ends the PR with the message, unless a required check is still in progress or expected", () => {
  const failed = (message: string) =>
    action({ status: "failed", details: { message } });
  assert.deepEqual(failed('Required status check "check" is failing'), {
    kind: "failed",
    message: 'Required status check "check" is failing',
  });
  for (const state of ["in progress", "expected"]) {
    const message = `Required status check "check" is ${state}. Stack merges are atomic`;
    assert.deepEqual(failed(message), { kind: "wait", message });
  }
});

void test("a reply with no status, no uuid or no JSON is unexpected", () => {
  assert.deepEqual(action({ message: "nope" }), { kind: "unexpected" });
  assert.deepEqual(action({ status: "weird" }), { kind: "unexpected" });
  assert.deepEqual(asyncAction(parseAsync("<html>bad gateway</html>")), {
    kind: "unexpected",
  });
  assert.deepEqual(asyncAction(parseAsync("")), { kind: "unexpected" });
});
