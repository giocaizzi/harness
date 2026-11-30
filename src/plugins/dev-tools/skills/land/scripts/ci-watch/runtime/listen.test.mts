import { test } from "node:test";
import assert from "node:assert/strict";
import { FakeClock, FakeGh, drive, type Reply } from "./fakes.mjs";
import { PR_EVENTS, listenFirst } from "./listen.mjs";

const URLS = [
  "https://github.com/acme/app/pull/1",
  "https://github.com/acme/app/pull/2",
];

function listen(
  route: (resource: string) => Reply,
  resources = URLS,
  secs = 30,
): { gh: FakeGh; result: ReturnType<typeof listenFirst>; clock: FakeClock } {
  const clock = new FakeClock();
  const gh = new FakeGh(clock, (args) =>
    route(args[args.indexOf("--resource") + 1] ?? ""),
  );
  const result = listenFirst(
    gh,
    resources,
    secs,
    clock.now() + (secs + 5) * 1000,
  );
  return { gh, result, clock };
}

void test("one listener per resource, with the same events and timeout", async () => {
  const { gh, result, clock } = listen(() => ({ code: 8 }));
  assert.deepEqual(await drive(clock, result), { kind: "woke" });
  assert.deepEqual(
    gh.calls.map((c) => c.args),
    URLS.map((url) => [
      "event",
      "listen",
      "--resource",
      url,
      "--event",
      PR_EVENTS,
      "--timeout",
      "30",
    ]),
  );
});

void test("the first listener to exit ends the wait; an event or its timeout wakes", async () => {
  for (const code of [0, 8]) {
    const { result, clock } = listen((url) =>
      url === URLS[1] ? { code, delay: 100 } : { hang: true },
    );
    assert.deepEqual(await drive(clock, result), { kind: "woke" });
    assert.ok(
      clock.now() < Date.parse("2026-01-01T00:00:10Z"),
      "the hung one was stopped",
    );
  }
});

void test("an unavailable listener reports its exit code and its last non-empty stderr line", async () => {
  const { result, clock } = listen(() => ({
    code: 1,
    delay: 100,
    stderr: 'Listening for events.\nunknown command "event" for "gh"\n\n',
  }));
  assert.deepEqual(await drive(clock, result), {
    kind: "unavailable",
    code: 1,
    why: 'unknown command "event" for "gh"',
  });
});

void test("a listener still running at the kill time is hung", async () => {
  const { result, clock } = listen(() => ({ hang: true }), URLS.slice(0, 1));
  assert.deepEqual(await drive(clock, result), { kind: "hung" });
  assert.equal(clock.now(), Date.parse("2026-01-01T00:00:35Z"));
});
