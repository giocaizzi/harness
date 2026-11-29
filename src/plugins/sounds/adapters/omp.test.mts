import assert from "node:assert/strict";
import { test } from "node:test";
import ompSoundsExtension from "./omp.mjs";
import type {
  OmpAgentEndEvent,
  OmpContext,
  OmpExtensionApi,
  OmpMessageEndEvent,
} from "./types.mjs";

interface Harness {
  clock: { t: number };
  emit: {
    start: () => void;
    message: (event: OmpMessageEndEvent) => void;
    compact: () => void;
    end: (event: OmpAgentEndEvent, ctx: OmpContext) => void;
  };
  played: string[];
  rang: () => number;
}

const setup = (): Harness => {
  const handlers: Record<string, (...args: never[]) => void> = {};
  const api = {
    on: (event: string, handler: (...args: never[]) => void) => {
      handlers[event] = handler;
    },
  } as unknown as OmpExtensionApi;
  const played: string[] = [];
  const clock = { t: 0 };
  let rang = 0;
  ompSoundsExtension(api, {
    play: (clip) => {
      played.push(clip);
    },
    bell: () => {
      rang++;
    },
    now: () => clock.t,
  });
  const call = (name: string, ...args: unknown[]): void => {
    (handlers[name] as unknown as (...a: unknown[]) => void)(...args);
  };
  return {
    clock,
    played,
    rang: () => rang,
    emit: {
      start: () => {
        call("agent_start");
      },
      message: (event) => {
        call("message_end", event);
      },
      compact: () => {
        call("session_compact");
      },
      end: (event, ctx) => {
        call("agent_end", event, ctx);
      },
    },
  };
};

const ui = (
  pct: number | null = 10,
  shown: string[] = [],
  agent?: OmpContext["agent"],
): OmpContext => ({
  hasUI: true,
  agent,
  getContextUsage: () => ({ percent: pct }),
  ui: {
    notify: (text) => {
      shown.push(text);
    },
  },
});

void test("terminal agent_end plays done once, rings, and ignores a duplicate", () => {
  const h = setup();
  h.emit.start();
  h.emit.end({}, ui());
  h.emit.end({}, ui());
  assert.deepEqual(h.played, ["done"]);
  assert.equal(h.rang(), 1);
});

void test("willContinue and awaitingAsyncWork are not completions", () => {
  const h = setup();
  const shown: string[] = [];
  h.emit.start();
  h.clock.t = 90_000;
  h.emit.end({ willContinue: true }, ui(95, shown));
  h.emit.end({ awaitingAsyncWork: true }, ui(95, shown));
  h.emit.end({ willContinue: false, awaitingAsyncWork: true }, ui(95, shown));
  assert.deepEqual(h.played, []);
  assert.deepEqual(shown, []);
  assert.equal(h.rang(), 0);
  h.emit.end({ willContinue: false, awaitingAsyncWork: false }, ui(10, shown));
  assert.deepEqual(h.played, ["done"]);
  assert.equal(h.rang(), 1);
});

for (const pause of [
  { willContinue: true },
  { willContinue: true, awaitingAsyncWork: true },
  { awaitingAsyncWork: true },
] satisfies OmpAgentEndEvent[]) {
  void test(`a resume after ${JSON.stringify(pause)} continues the same turn`, () => {
    const h = setup();
    const shown: string[] = [];
    h.emit.start();
    h.clock.t = 90_000;
    h.emit.end(pause, ui(10, shown));
    h.emit.start();
    h.clock.t = 95_000;
    h.emit.end({}, ui(10, shown));
    assert.deepEqual(h.played, ["done"]);
    assert.deepEqual(shown, ["Turn finished in 1m 35s"]);
    assert.equal(h.rang(), 1);
  });
}

void test("error and abort before a pause carry over the resume", () => {
  const h = setup();
  h.emit.start();
  h.emit.message({ message: { role: "assistant", stopReason: "error" } });
  h.emit.end({ willContinue: true }, ui());
  h.emit.start();
  h.emit.end({}, ui());
  assert.deepEqual(h.played, ["error"]);
  h.emit.start();
  h.emit.message({ message: { role: "assistant", stopReason: "aborted" } });
  h.emit.end({ willContinue: true, awaitingAsyncWork: true }, ui());
  h.emit.start();
  h.emit.end({}, ui());
  assert.deepEqual(h.played, ["error"]);
  assert.equal(h.rang(), 1);
});

void test("an agent_start after a terminal end opens a new turn", () => {
  const h = setup();
  const shown: string[] = [];
  h.emit.start();
  h.emit.message({ message: { role: "assistant", stopReason: "error" } });
  h.clock.t = 90_000;
  h.emit.end({ awaitingAsyncWork: true }, ui(10, shown));
  h.emit.start();
  h.clock.t = 95_000;
  h.emit.end({}, ui(10, shown));
  h.clock.t = 200_000;
  h.emit.start();
  h.clock.t = 205_000;
  h.emit.end({}, ui(10, shown));
  assert.deepEqual(h.played, ["error", "done"]);
  assert.deepEqual(shown, ["The turn ended on an API error"]);
  assert.equal(h.rang(), 2);
});

void test("an aborted assistant message plays nothing and does not ring", () => {
  const h = setup();
  const shown: string[] = [];
  h.emit.start();
  h.clock.t = 90_000;
  h.emit.message({ message: { role: "assistant", stopReason: "aborted" } });
  h.emit.end({}, ui(10, shown));
  assert.deepEqual(h.played, []);
  assert.deepEqual(shown, []);
  assert.equal(h.rang(), 0);
});

void test("an error assistant message plays error and notifies; non-assistant messages are ignored", () => {
  const h = setup();
  const shown: string[] = [];
  h.emit.start();
  h.emit.message({ message: { role: "user", stopReason: "error" } });
  h.emit.end({}, ui(10, shown));
  assert.deepEqual(h.played, ["done"]);
  h.emit.start();
  h.emit.message({ message: { role: "assistant", stopReason: "error" } });
  h.emit.end({}, ui(10, shown));
  assert.deepEqual(h.played, ["done", "error"]);
  assert.deepEqual(shown, ["The turn ended on an API error"]);
});

void test("agent_start resets error, abort and the settled latch", () => {
  const h = setup();
  h.emit.start();
  h.emit.message({ message: { role: "assistant", stopReason: "aborted" } });
  h.emit.end({}, ui());
  h.emit.start();
  h.emit.end({}, ui());
  h.emit.start();
  h.emit.message({ message: { role: "assistant", stopReason: "error" } });
  h.emit.end({}, ui());
  h.emit.start();
  h.emit.end({}, ui());
  assert.deepEqual(h.played, ["done", "error", "done"]);
});

void test("context threshold alerts once, and session_compact resets it", () => {
  const h = setup();
  const shown: string[] = [];
  h.emit.start();
  h.emit.end({}, ui(85, shown));
  assert.deepEqual(h.played, ["done", "alert"]);
  assert.match(shown.at(-1) ?? "", /Context 85%/);
  h.emit.start();
  h.emit.end({}, ui(86, shown));
  assert.deepEqual(h.played, ["done", "alert", "done"]);
  h.emit.compact();
  h.emit.start();
  h.emit.end({}, ui(86, shown));
  assert.deepEqual(h.played, ["done", "alert", "done", "done", "alert"]);
});

void test("a long main turn notifies; a subagent plays tick without a notice", () => {
  const h = setup();
  const shown: string[] = [];
  h.emit.start();
  h.clock.t = 90_000;
  h.emit.end({}, ui(10, shown));
  assert.match(shown[0] ?? "", /Turn finished in 1m 30s/);
  h.emit.start();
  h.clock.t = 200_000;
  h.emit.end({}, ui(10, shown, { kind: "sub", id: "a1" }));
  h.emit.start();
  h.emit.end({}, ui(10, shown, { kind: "sub" }));
  h.emit.start();
  h.emit.end({}, ui(10, shown, { kind: "main", id: "m" }));
  assert.deepEqual(h.played, ["done", "tick", "tick", "done"]);
  assert.equal(shown.length, 1);
});

void test("without a UI clips still play but nothing rings or notifies", () => {
  const h = setup();
  h.emit.start();
  h.clock.t = 90_000;
  h.emit.end({}, { hasUI: false, getContextUsage: () => ({ percent: 91 }) });
  assert.deepEqual(h.played, ["done", "alert"]);
  assert.equal(h.rang(), 0);
  h.emit.start();
  h.emit.end({}, { hasUI: true });
  assert.deepEqual(h.played, ["done", "alert", "done"]);
  assert.equal(h.rang(), 0);
});
