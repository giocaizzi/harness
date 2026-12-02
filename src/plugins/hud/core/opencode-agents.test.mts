import { test } from "node:test";
import assert from "node:assert/strict";
import { createChildren } from "./opencode-agents.mjs";
import type { OpencodeEvent } from "./opencode-agents.mjs";

const ev = (type: string, data: OpencodeEvent["data"]): OpencodeEvent => ({
  type,
  data,
});

void test("createChildren: each busy child session of a session with its agent, model and variant", () => {
  const kids = createChildren();
  const seen = (e?: OpencodeEvent): boolean => kids.on(e);
  assert.equal(
    seen(ev("session.created", { sessionID: "ses_p", agent: "build" })),
    false,
  );
  assert.equal(
    seen(
      ev("session.step.started", {
        sessionID: "ses_p",
        agent: "build",
        model: { id: "mock" },
      }),
    ),
    false,
  );
  assert.equal(
    seen(
      ev("session.created", {
        sessionID: "ses_a",
        parentID: "ses_p",
        agent: "scout",
      }),
    ),
    true,
  );
  assert.equal(kids.parts("ses_p"), "[ scout]");
  seen(ev("session.status", { sessionID: "ses_a", status: { type: "busy" } }));
  seen(
    ev("session.step.started", {
      sessionID: "ses_a",
      agent: "scout",
      model: { id: "claude-haiku-5-5", variant: "low" },
    }),
  );
  seen(
    ev("session.created", {
      sessionID: "ses_b",
      parentID: "ses_p",
      agent: "escalate",
      model: { id: "gpt-6" },
    }),
  );
  assert.equal(
    kids.parts("ses_p"),
    "[ scout · claude-haiku-5-5 · low] [ escalate · gpt-6]",
  );
  assert.equal(kids.parts("ses_a"), "");
  assert.equal(
    seen(
      ev("session.status", { sessionID: "ses_a", status: { type: "idle" } }),
    ),
    true,
  );
  assert.equal(kids.parts("ses_p"), "[ escalate · gpt-6]");
  seen(ev("session.status", { sessionID: "ses_a", status: { type: "busy" } }));
  seen(
    ev("session.model.selected", {
      sessionID: "ses_b",
      model: { id: "gpt-6", variant: "high" },
    }),
  );
  assert.equal(
    kids.parts("ses_p"),
    "[ scout · claude-haiku-5-5 · low] [ escalate · gpt-6 · high]",
  );
  assert.equal(seen(ev("session.deleted", { sessionID: "ses_b" })), true);
  assert.equal(kids.parts("ses_p"), "[ scout · claude-haiku-5-5 · low]");
  assert.equal(
    seen(
      ev("session.status", { sessionID: "ses_x", status: { type: "busy" } }),
    ),
    false,
  );
  assert.equal(seen({}), false);
  assert.equal(seen(undefined), false);
});
