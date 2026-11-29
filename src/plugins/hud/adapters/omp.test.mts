import assert from "node:assert/strict";
import { test } from "node:test";
import ompHudExtension, { ompOptions } from "./omp.mjs";
import type { OmpApi, OmpContext } from "./omp.mjs";
import { repoOf } from "../core/forge/links.mjs";
import { createFacts } from "../core/rewrite/facts.mjs";

type Handler = (e: Record<string, unknown>, ctx: OmpContext) => unknown;
type Renderer = Parameters<
  NonNullable<OmpApi["registerAssistantTextRenderer"]>
>[0];

const origin = repoOf("git@github.com:o/r.git");
const repo = { ahead: 0, behind: 0, changes: null, pr: null, links: origin };

function setup(deps: Parameters<typeof ompHudExtension>[1] = {}) {
  const handlers: Record<string, Handler> = {};
  const commands: Record<
    string,
    { handler: (a: string, c: OmpContext) => unknown }
  > = {};
  let renderer: Renderer | undefined;
  ompHudExtension(
    {
      on: (e, fn) => {
        handlers[e] = fn;
      },
      registerCommand: (n, c) => {
        commands[n] = c;
      },
      registerAssistantTextRenderer: (r) => {
        renderer = r;
      },
    },
    {
      readRepo: () => Promise.resolve(repo),
      hyperlinks: () => true,
      options: {},
      env: {},
      ...deps,
    },
  );
  const status: (string | undefined)[] = [];
  const ctx: OmpContext = {
    hasUI: true,
    cwd: "/r",
    model: { id: "gpt-x" },
    getContextUsage: () => ({ percent: 42.4 }),
    ui: {
      setStatus: (k, v) => {
        assert.equal(k, "hud");
        status.push(v);
      },
    },
  };
  const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0));
  return { handlers, commands, ctx, status, tick, render: () => renderer };
}

void test("status lifecycle: session start, turn end and terminal agent end draw; a continuing agent end does not", async () => {
  const { handlers, ctx, status, tick } = setup();
  handlers.session_start?.({}, ctx);
  await tick();
  assert.equal(status.length, 1);
  assert.match(status[0] ?? "", /ctx:42%.*gpt-x/);
  handlers.turn_end?.({}, ctx);
  assert.equal(status.length, 2);
  handlers.agent_end?.({ willContinue: true }, ctx);
  handlers.agent_end?.({ awaitingAsyncWork: true }, ctx);
  await tick();
  assert.equal(status.length, 2);
  handlers.agent_end?.({}, ctx);
  await tick();
  assert.equal(status.length, 3);
});

void test("no UI: nothing is drawn and nothing throws", async () => {
  const { handlers, ctx, status, tick } = setup();
  const headless: OmpContext = { ...ctx, hasUI: false, ui: undefined };
  handlers.session_start?.({}, headless);
  handlers.turn_end?.({}, headless);
  handlers.agent_end?.({}, headless);
  await tick();
  assert.deepEqual(status, []);
  const noSetter: OmpContext = { ...ctx, ui: {} };
  assert.doesNotThrow(() => handlers.turn_end?.({}, noSetter));
});

const row = (o: Record<string, unknown>): Record<string, unknown> => ({
  index: 0,
  id: "0-a",
  agent: "plan",
  status: "running",
  ...o,
});
const progress = (...rows: Record<string, unknown>[]) => ({
  partialResult: { details: { progress: rows } },
});

void test("native task: children come from details.progress, only pending and running rows stay, and the call end clears them", async () => {
  const { handlers, ctx, status, tick } = setup();
  handlers.session_start?.({}, ctx);
  await tick();
  const upd = (rows: Record<string, unknown>[]) =>
    handlers.tool_execution_update?.(
      { toolName: "task", toolCallId: "t1", ...progress(...rows) },
      ctx,
    );
  // a start event alone shows nothing: the progress rows are the source
  handlers.tool_execution_start?.(
    {
      toolName: "task",
      toolCallId: "t1",
      args: { tasks: [{ agent: "explore" }] },
    },
    ctx,
  );
  assert.doesNotMatch(status.at(-1) ?? "", /explore/);
  upd([
    row({ index: 0, id: "0-a", agent: "explore", status: "running" }),
    row({ index: 1, id: "1-b", agent: "review", status: "pending" }),
    row({ index: 2, id: "2-c", agent: "done", status: "completed" }),
  ]);
  const line = status.at(-1) ?? "";
  assert.match(line, /explore\].*review\]/);
  assert.doesNotMatch(line, /done/);
  upd([
    row({ index: 0, id: "0-a", agent: "explore", status: "completed" }),
    row({ index: 1, id: "1-b", agent: "review", status: "running" }),
  ]);
  assert.doesNotMatch(status.at(-1) ?? "", /explore/);
  assert.match(status.at(-1) ?? "", /review\]/);
  handlers.tool_execution_end?.(
    {
      toolName: "task",
      toolCallId: "t1",
      result: { details: { progress: [] } },
    },
    ctx,
  );
  assert.doesNotMatch(status.at(-1) ?? "", /review/);
});

void test("model and effort come only from resolvedModelIdentity and resolvedThinkingLevel; patterns, roles and details.model are never shown", async () => {
  const { handlers, ctx, status, tick } = setup();
  handlers.session_start?.({}, ctx);
  await tick();
  assert.equal(
    handlers.before_subagent_spawn,
    undefined,
    "the spawn callback has no tool-call id, so it is not used for children",
  );
  const upd = (
    rows: Record<string, unknown>[],
    extra: Record<string, unknown> = {},
  ) =>
    handlers.tool_execution_update?.(
      {
        toolName: "task",
        toolCallId: "t",
        partialResult: { details: { progress: rows, ...extra } },
      },
      ctx,
    );
  upd(
    [
      row({
        modelOverride: ["anthropic/opus-9"],
        modelRole: "smol",
        resolvedModel: "x/y:high",
      }),
    ],
    {
      model: "legacy/model",
      thinking: "low",
    },
  );
  const unresolved = status.at(-1) ?? "";
  assert.match(unresolved, /plan\]/);
  assert.doesNotMatch(unresolved, /opus-9|smol|legacy|low|high|x\/y/);
  upd([
    row({
      resolvedModelIdentity: "prov/real-1",
      resolvedThinkingLevel: "high",
    }),
  ]);
  assert.match(status.at(-1) ?? "", /plan · prov\/real-1 · high\]/);
  upd([row({ resolvedModelIdentity: "prov/real-1" })]);
  assert.match(status.at(-1) ?? "", /plan · prov\/real-1\]/);
});

void test("a child is tracked by its row id; the row index is the fallback", async () => {
  const { handlers, ctx, status, tick } = setup();
  handlers.session_start?.({}, ctx);
  await tick();
  handlers.tool_execution_update?.(
    {
      toolName: "task",
      toolCallId: "t",
      ...progress(
        { index: 3, agent: "a", status: "running" },
        { index: 4, agent: "b", status: "running" },
      ),
    },
    ctx,
  );
  assert.match(status.at(-1) ?? "", /a\].*b\]/);
  handlers.tool_execution_update?.(
    { toolName: "other", toolCallId: "t", ...progress(row({ agent: "z" })) },
    ctx,
  );
  assert.doesNotMatch(status.at(-1) ?? "", /z\]/);
});

void test("before_agent_start returns the extended system prompt array without mutating the event, once repo is read", async () => {
  const { handlers, ctx, tick } = setup();
  const prompt = ["base"];
  assert.equal(
    handlers.before_agent_start?.({ systemPrompt: prompt }, ctx),
    undefined,
  );
  handlers.session_start?.({}, ctx);
  await tick();
  const out = handlers.before_agent_start?.({ systemPrompt: prompt }, ctx) as {
    systemPrompt: string[];
  };
  assert.equal(out.systemPrompt.length, 2);
  assert.equal(out.systemPrompt[0], "base");
  assert.match(
    out.systemPrompt[1] ?? "",
    /bare `#N` means an issue or pull request of o\/r/,
  );
  assert.deepEqual(prompt, ["base"]);
  assert.equal(
    handlers.before_agent_start?.({ systemPrompt: out.systemPrompt }, ctx),
    undefined,
  );
});

void test("the assistant text renderer changes the displayed text only; the stored message is untouched", async () => {
  const facts = () =>
    createFacts({
      state: () => Promise.resolve({ kind: "pr", state: "merged" }),
    });
  const { handlers, ctx, tick, render } = setup({ facts });
  assert.equal(typeof render(), "function");
  assert.equal(handlers.message_end, undefined, "no message_end replacement");
  assert.equal(handlers.assistant_message, undefined, "no persisted rewrite");
  const render1 = render();
  assert.equal(
    render1?.({ text: "see #3" }),
    undefined,
    "no session yet: drawn as is",
  );
  handlers.session_start?.({}, ctx);
  await tick();
  const stored = {
    role: "assistant",
    timestamp: 1,
    content: [
      { type: "text", text: "see #3, key ghp_abcdefghijklmnopqrstuvwx1234" },
    ],
  };
  const snapshot = JSON.stringify(stored);
  const shown = render1?.({
    text: stored.content[0]?.text ?? "",
    message: stored,
    contentIndex: 0,
    streaming: false,
  });
  assert.ok(shown);
  assert.match(shown, /#3\]\(https:\/\/github\.com\/o\/r\/issues\/3\)/);
  assert.match(shown, /ghp_••••••••/);
  assert.equal(JSON.stringify(stored), snapshot);
  assert.equal(render1?.({ text: "plain words" }), undefined);
  assert.equal(
    render1?.({ text: "see #3", message: { role: "user" } }),
    undefined,
  );
});

void test("a streaming block masks a credential cut off at its end; a finished block draws a short look-alike as written", async () => {
  const { ctx, handlers, tick, render } = setup({ hyperlinks: () => false });
  handlers.session_start?.({}, ctx);
  await tick();
  const message = { role: "assistant" };
  for (const shown of ["key ghp_a", "key ghp_abcdefghij"])
    assert.equal(
      render()?.({ text: shown, message, streaming: true }),
      "key ghp_••••••••",
      shown,
    );
  assert.equal(
    render()?.({ text: "key ghp_abcdefghij", message }),
    "key ghp_••••••••",
    "no streaming flag: masked as if still streaming",
  );
  assert.equal(
    render()?.({ text: "key ghp_abcdefghij", message, streaming: false }),
    undefined,
  );
  assert.equal(
    render()?.({ text: "plain words", message, streaming: true }),
    undefined,
  );
});

void test("without hyperlink support only secrets are masked in the display", async () => {
  const { ctx, handlers, tick, render } = setup({ hyperlinks: () => false });
  handlers.session_start?.({}, ctx);
  await tick();
  assert.equal(
    render()?.({
      text: "see #3, key ghp_abcdefghijklmnopqrstuvwx1234",
      message: { role: "assistant" },
    }),
    "see #3, key ghp_••••••••",
  );
});

void test("a pending lookup redraws the reply in place once it settles", async () => {
  const rerendered: number[] = [];
  const facts = () =>
    createFacts({
      state: () => Promise.resolve({ kind: "pr", state: "merged" }),
    });
  const { handlers, ctx, tick, render } = setup({ facts });
  const ui = { ...ctx.ui, rerenderMessage: (t: number) => rerendered.push(t) };
  handlers.session_start?.({}, { ...ctx, ui });
  await tick();
  const first = render()?.({
    text: "see #3",
    message: { role: "assistant", timestamp: 9 },
  });
  assert.ok(first);
  await tick();
  await tick();
  assert.deepEqual(rerendered, [9]);
  const second = render()?.({
    text: "see #3",
    message: { role: "assistant", timestamp: 9 },
  });
  assert.notEqual(second, first, "the settled state is drawn on the redraw");
});

void test("/refresh-refs clears lookups and notifies", async () => {
  const notes: string[] = [];
  let made = 0;
  const facts = () => {
    made++;
    return createFacts();
  };
  const { handlers, commands, ctx, tick, render } = setup({ facts });
  const noted: OmpContext = {
    ...ctx,
    ui: { ...ctx.ui, notify: (m) => notes.push(m) },
  };
  handlers.session_start?.({}, ctx);
  await tick();
  render()?.({ text: "see #3", message: { role: "assistant" } });
  render()?.({ text: "see #3", message: { role: "assistant" } });
  assert.equal(made, 1);
  await commands["refresh-refs"]?.handler("", noted);
  render()?.({ text: "see #3", message: { role: "assistant" } });
  assert.equal(made, 2);
  assert.equal(notes.length, 1);
});

void test("ompOptions: hud.json in the host's agent directory over the defaults; no directory, no file or broken JSON is functional", () => {
  const seen: string[] = [];
  const read = (p: string): string => {
    seen.push(p);
    return '{"editor":"zed","replyTimes":"on"}';
  };
  assert.deepEqual(ompOptions("/agent", read), {
    replyTimes: "on",
    editor: "zed",
  });
  assert.equal(seen[0], "/agent/hud.json");
  assert.deepEqual(ompOptions(undefined, read), { replyTimes: "off" });
  assert.equal(seen.length, 1, "no guessed path without a directory");
  assert.deepEqual(
    ompOptions("/agent", () => "not json"),
    { replyTimes: "off" },
  );
  assert.deepEqual(
    ompOptions("/agent", () => {
      throw new Error("ENOENT");
    }),
    { replyTimes: "off" },
  );
});
