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
      options: {},
      env: {},
      ...deps,
    },
  );
  const ctx: OmpContext = { hasUI: true, cwd: "/r", ui: {} };
  const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0));
  return { handlers, commands, ctx, tick, render: () => renderer };
}

void test("repo lifecycle: session start and terminal agent end read the repo; a continuing agent end does not; no footer handlers", async () => {
  let reads = 0;
  const { handlers, ctx, tick } = setup({
    readRepo: () => {
      reads += 1;
      return Promise.resolve(repo);
    },
  });
  assert.equal(handlers.turn_end, undefined);
  assert.equal(handlers.tool_execution_update, undefined);
  assert.equal(handlers.tool_execution_end, undefined);
  handlers.session_start?.({}, ctx);
  await tick();
  assert.equal(reads, 1);
  handlers.agent_end?.({ willContinue: true }, ctx);
  handlers.agent_end?.({ awaitingAsyncWork: true }, ctx);
  await tick();
  assert.equal(reads, 1);
  handlers.agent_end?.({}, ctx);
  await tick();
  assert.equal(reads, 2);
});

void test("no UI: nothing throws", async () => {
  const { handlers, ctx, tick } = setup();
  const headless: OmpContext = { ...ctx, hasUI: false, ui: undefined };
  assert.doesNotThrow(() => handlers.session_start?.({}, headless));
  assert.doesNotThrow(() => handlers.agent_end?.({}, headless));
  await tick();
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
  const { ctx, handlers, tick, render } = setup();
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

void test("no terminal gate: under tmux and a dumb terminal the reply still gets Markdown links, masks and status glyphs", async () => {
  const facts = () =>
    createFacts({
      state: () => Promise.resolve({ kind: "pr", state: "merged" }),
    });
  const { ctx, handlers, tick, render } = setup({
    facts,
    env: { TMUX: "x", TERM: "dumb" },
  });
  handlers.session_start?.({}, ctx);
  await tick();
  const message = { role: "assistant" };
  render()?.({ text: "see #3", message, streaming: false });
  await tick();
  const out = render()?.({
    text: "see #3, key ghp_abcdefghijklmnopqrstuvwx1234\n\nlint: passed",
    message,
    streaming: false,
  });
  assert.ok(out);
  assert.match(out, /\[[^\]]*#3\]\(https:\/\/github\.com\/o\/r\/issues\/3\)/);
  assert.match(out, /ghp_••••••••/);
  assert.doesNotMatch(out, /abcdefghijklmnop/);
  assert.match(out, /lint: ✓|✓/);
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
