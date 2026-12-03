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

type Presenter = Parameters<
  NonNullable<OmpApi["registerTranscriptPresenter"]>
>[0];

function focusSetup(
  opts: {
    presenters?: boolean;
    options?: Record<string, unknown>;
    setting?: { value: boolean; configured: boolean };
  } = {},
) {
  const handlers: Record<string, Handler> = {};
  const commands: Record<
    string,
    { handler: (a: string, c: OmpContext) => unknown }
  > = {};
  let presenter: Presenter | undefined;
  const setting = opts.setting;
  const log: string[] = [];
  const api: OmpApi = {
    on: (e, fn) => {
      handlers[e] = fn;
    },
    registerCommand: (n, c) => {
      commands[n] = c;
    },
    ...(opts.presenters === false
      ? {}
      : {
          registerTranscriptPresenter: (p: Presenter) => {
            presenter = p;
          },
        }),
    ...(setting
      ? {
          pi: {
            settings: "scope",
            cfgExtensionTranscriptPresenters: {
              get: () => setting.value,
              isConfigured: () => setting.configured,
              override: (_s: unknown, v: boolean) => {
                log.push(`override ${String(v)}`);
                setting.value = v;
              },
              clearOverride: () => {
                log.push("clear");
                setting.value = false;
              },
            },
          },
        }
      : {}),
  };
  ompHudExtension(api, {
    readRepo: () => Promise.resolve(repo),
    options: opts.options ?? {},
    env: {},
  });
  const notes: string[] = [];
  const refreshed: string[][] = [];
  const ctx: OmpContext = {
    hasUI: true,
    cwd: "/r",
    ui: {
      notify: (m) => notes.push(m),
      refreshTranscript: (ids) => refreshed.push(ids),
    },
  };
  const ask = (id: string, type = "toolCall") =>
    presenter?.({
      type,
      id,
      toolName: "read",
      args: {},
      isError: false,
      isPartial: false,
    });
  const call = (
    id: string,
    toolName: string,
    input: Record<string, unknown> = {},
  ) =>
    handlers.tool_call?.(
      { type: "tool_call", toolCallId: id, toolName, input },
      ctx,
    );
  const result = (id: string, isError = false, details?: unknown) =>
    handlers.tool_result?.(
      { type: "tool_result", toolCallId: id, isError, details },
      ctx,
    );
  handlers.session_start?.({}, ctx);
  return {
    handlers,
    commands,
    ctx,
    notes,
    refreshed,
    log,
    ask,
    call,
    result,
    presenter: () => presenter,
  };
}

void test("focus off (the default): the presenter answers nothing, so OMP's own tool display governs", () => {
  const f = focusSetup();
  assert.ok(f.presenter(), "the presenter is registered");
  assert.ok(f.commands.focus, "/focus is registered");
  assert.equal(f.commands.tools, undefined, "OMP's own /tools is left alone");
  f.handlers.agent_start?.({}, f.ctx);
  f.call("a", "read", { path: "x" });
  f.result("a");
  assert.equal(f.ask("a"), undefined);
  assert.deepEqual(f.refreshed, [], "nothing redraws while focus is off");
});

void test("focus on: the run's first call carries the summary, its other calls are hidden, failures are counted", () => {
  const f = focusSetup();
  void f.commands.focus?.handler("", f.ctx);
  f.handlers.agent_start?.({}, f.ctx);
  f.call("a", "grep");
  f.call("b", "read", { path: "src/x.ts:10-20" });
  f.call("c", "read", { path: "src/x.ts:40-50" });
  f.call("d", "bash");
  f.call("e", "edit");
  assert.deepEqual(f.ask("a"), {
    compact: {
      label:
        "Searched for 1 pattern, read 1 file, ran 1 shell command, edited 1 file…",
    },
  });
  f.result("a");
  f.result("b");
  f.result("c");
  f.result("d", true);
  f.result("e", false, {
    diff: "-a\n+b\n+c",
    perFileResults: [
      { path: "/r/y.ts", diff: "-a\n+b\n+c" },
      { path: "/r/z.ts", diff: "+d" },
    ],
  });
  assert.deepEqual(f.ask("a"), {
    compact: {
      label:
        "Searched for 1 pattern, read 1 file, ran 1 shell command, edited 2 files +3 -1 · 1 failed",
    },
  });
  for (const id of ["b", "c", "d", "e"]) assert.equal(f.ask(id), "hidden", id);
  assert.equal(
    f.ask("e", "message"),
    undefined,
    "non-toolCall blocks are not answered",
  );
  assert.equal(
    f.ask("unknown"),
    undefined,
    "a call hud did not see stays OMP's",
  );
  assert.deepEqual(
    f.refreshed.at(-1),
    ["a"],
    "a landing result redraws the run's first call",
  );
  assert.ok(
    f.refreshed.some((ids) => ids.includes("d")),
    "a new call is redrawn so it can hide",
  );
});

void test("answers are keyed by call id: a rebuild after later runs asks earlier runs and gets the same answers", () => {
  const f = focusSetup();
  void f.commands.focus?.handler("on", f.ctx);
  f.handlers.agent_start?.({}, f.ctx);
  f.call("a", "read", { path: "x" });
  f.result("a");
  f.handlers.agent_end?.({ willContinue: true }, f.ctx);
  f.handlers.agent_start?.({}, f.ctx);
  f.call("b", "bash");
  f.result("b", true);
  f.handlers.agent_end?.({ messages: [] }, f.ctx);
  const firstRun = f.ask("a");
  assert.deepEqual(
    firstRun,
    {
      compact: { label: "Read 1 file, ran 1 shell command · 1 failed" },
    },
    "a continuing agent end keeps the prompt's run open",
  );
  f.handlers.agent_start?.({}, f.ctx);
  f.call("c", "grep");
  f.result("c");
  f.handlers.agent_end?.({}, f.ctx);
  assert.deepEqual(f.ask("c"), {
    compact: { label: "Searched for 1 pattern" },
  });
  assert.deepEqual(f.ask("a"), firstRun);
  assert.equal(f.ask("b"), "hidden");
  void f.commands.focus?.handler("", f.ctx);
  assert.equal(
    f.ask("a"),
    undefined,
    "toggled off, every block is OMP's again",
  );
  assert.deepEqual(
    f.refreshed.at(-1)?.sort(),
    ["a", "b", "c"],
    "the toggle redraws every known call",
  );
});

void test("nested eval calls and an advisor's calls are not counted", () => {
  const f = focusSetup();
  void f.commands.focus?.handler("on", f.ctx);
  f.handlers.agent_start?.({}, f.ctx);
  f.call("a", "eval");
  f.handlers.tool_call?.(
    { toolCallId: "n", parentToolCallId: "a", toolName: "read", input: {} },
    f.ctx,
  );
  f.handlers.tool_call?.(
    { toolCallId: "s", toolName: "read", input: {} },
    { ...f.ctx, agent: { kind: "sub" } },
  );
  assert.deepEqual(f.ask("a"), { compact: { label: "Ran 1 eval cell…" } });
  assert.equal(f.ask("n"), undefined);
  assert.equal(f.ask("s"), undefined);
});

void test("/focus turns OMP's presenter setting on for the process only when the user left it unset, and releases it", () => {
  const unset = focusSetup({ setting: { value: false, configured: false } });
  void unset.commands.focus?.handler("on", unset.ctx);
  void unset.commands.focus?.handler("off", unset.ctx);
  assert.deepEqual(unset.log, ["override true", "clear"]);
  const off = focusSetup({ setting: { value: false, configured: true } });
  void off.commands.focus?.handler("on", off.ctx);
  void off.commands.focus?.handler("off", off.ctx);
  void off.commands.focus?.handler("on", off.ctx);
  assert.deepEqual(off.log, [], "a user's explicit off is kept");
  assert.equal(
    off.notes.filter((n) =>
      n.includes("omp config set extensionRenderers.transcriptPresenters true"),
    ).length,
    1,
    "the user is told once",
  );
});

void test('viewMode "focus" in hud.json forces the view on and wins over /focus', () => {
  const f = focusSetup({
    options: { viewMode: "focus" },
    setting: { value: false, configured: false },
  });
  assert.deepEqual(f.log, ["override true"]);
  void f.commands.focus?.handler("off", f.ctx);
  f.handlers.agent_start?.({}, f.ctx);
  f.call("a", "bash");
  assert.deepEqual(f.ask("a"), { compact: { label: "Ran 1 shell command…" } });
  assert.ok(f.notes.some((n) => n.includes("viewMode")));
});

void test("an OMP without transcript presenters: nothing throws and /focus says why it cannot draw", () => {
  const f = focusSetup({ presenters: false });
  assert.equal(f.presenter(), undefined);
  assert.doesNotThrow(() => f.commands.focus?.handler("", f.ctx));
  assert.ok(f.notes.some((n) => n.includes("transcript presenters")));
});

class FakeSetting {
  static values = new Map<string, unknown>();
  static configured = new Set<string>();
  static log: string[] = [];
  readonly id: string;
  constructor(definition: { id: string }) {
    this.id = definition.id;
  }
  get(): unknown {
    return FakeSetting.values.get(this.id) ?? false;
  }
  isConfigured(): boolean {
    return FakeSetting.configured.has(this.id);
  }
  override(_scope: unknown, value: boolean): void {
    FakeSetting.log.push(`${this.id}=${String(value)}`);
    FakeSetting.values.set(this.id, value);
  }
  clearOverride(): void {
    FakeSetting.values.delete(this.id);
  }
}

function linksSetup(
  opts: {
    schemes?: boolean;
    options?: Record<string, unknown>;
    mouse?: "unset" | "off" | "on";
    clicks?: boolean;
    platform?: string;
    fail?: boolean;
  } = {},
) {
  FakeSetting.values.clear();
  FakeSetting.configured.clear();
  FakeSetting.log = [];
  if (opts.mouse === "off") FakeSetting.configured.add("tui.mouse");
  if (opts.mouse === "on") {
    FakeSetting.configured.add("tui.mouse");
    FakeSetting.values.set("tui.mouse", true);
  }
  const handlers: Record<string, Handler> = {};
  const schemes: string[] = [];
  const opened: { file: string; args: string[] }[] = [];
  const notes: string[] = [];
  let renderer: Renderer | undefined;
  ompHudExtension(
    {
      on: (e, fn) => {
        handlers[e] = fn;
      },
      registerAssistantTextRenderer: (r) => {
        renderer = r;
      },
      ...(opts.schemes === false
        ? {}
        : { registerLinkScheme: (s: string) => schemes.push(s) }),
      pi: {
        settings: "scope",
        cfgExtensionTranscriptPresenters: new FakeSetting({
          id: "extensionRenderers.transcriptPresenters",
        }),
      },
    },
    {
      readRepo: () => Promise.resolve(repo),
      facts: () => createFacts(),
      options: opts.options ?? {},
      env: {},
      platform: opts.platform ?? "darwin",
      exec: (file, args) => {
        opened.push({ file, args });
        return opts.fail
          ? Promise.reject(new Error("boom"))
          : Promise.resolve();
      },
    },
  );
  const ctx: OmpContext = {
    hasUI: true,
    cwd: "/r",
    ui: {
      notify: (m) => notes.push(m),
      getLinkClicksAvailable: () => opts.clicks ?? true,
    },
  };
  handlers.session_start?.({}, ctx);
  const draw = (text: string) =>
    renderer?.({ text, message: { role: "assistant" }, streaming: false });
  const click = (url: string) =>
    handlers.link_activate?.(
      { type: "link_activate", url, scheme: "hud-open" },
      ctx,
    );
  return { handlers, schemes, opened, notes, draw, click, ctx };
}

const enc = (u: string): string =>
  `hud-open:${encodeURIComponent(u).replace(/\(/g, "%28").replace(/\)/g, "%29")}`;

void test("links: hud claims its scheme and points web links at it after its own rewrite", async () => {
  const l = linksSetup();
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(l.schemes, ["hud-open"]);
  const out = l.draw(
    "See #3 and [the docs](https://example.com/d), or https://example.org/x, and https://github.com/x/y/issues/9 end",
  );
  assert.ok(out);
  const issue = enc("https://github.com/o/r/issues/3");
  assert.match(
    out,
    new RegExp(`#3\\]\\(${issue}\\)(?! \\()`),
    "hud's own ref link is clickable and shows no URL",
  );
  assert.ok(
    out.includes(
      `[the docs](${enc("https://example.com/d")}) ([https://example.com/d](${enc("https://example.com/d")}))`,
    ),
    "a labelled link the model wrote keeps its destination visible",
  );
  assert.ok(
    out.includes(`[https://example.org/x](${enc("https://example.org/x")}),`),
  );
  const nine = enc("https://github.com/x/y/issues/9");
  assert.match(
    out,
    new RegExp(
      `x/y#9\\]\\(${nine}\\) \\(\\[https://github\\.com/x/y/issues/9\\]\\(${nine}\\)\\) end`,
    ),
    "a URL the model wrote stays visible after hud's short label",
  );
  assert.doesNotMatch(
    out,
    /\]\(https?:/,
    "no web link is left to the terminal",
  );
});

void test("links: drawn as is while OMP cannot route a pick, or with clickableLinks off", () => {
  const text = "[the docs](https://example.com/d)";
  assert.equal(linksSetup({ clicks: false }).draw(text), undefined);
  const off = linksSetup({ options: { clickableLinks: false } });
  assert.equal(off.draw(text), undefined);
  assert.deepEqual(FakeSetting.log, [], "off: tui.mouse is left alone");
});

void test("links: link_activate opens only a valid http(s) URL of hud's scheme, through the opener, without a shell", async () => {
  const l = linksSetup();
  const u = "https://example.com/a_(b)?q=1&r=2";
  await l.click(enc(u));
  assert.deepEqual(l.opened, [{ file: "open", args: [u] }]);
  for (const bad of [
    enc("file:///etc/passwd"),
    enc("javascript:alert(1)"),
    enc("https://user:pw@example.com"),
    `hud-open:${encodeURIComponent("https://example.com/\u0007")}`,
    "hud-open:%E0%A4%A",
    "other:https%3A%2F%2Fexample.com",
    "hud-open:",
  ])
    await l.click(bad);
  assert.equal(l.opened.length, 1, "nothing else is opened");
  const linux = linksSetup({ platform: "linux" });
  await linux.click(enc(u));
  const win = linksSetup({ platform: "win32" });
  await win.click(enc(u));
  assert.deepEqual(linux.opened, [{ file: "xdg-open", args: [u] }]);
  assert.deepEqual(win.opened, [
    { file: "rundll32.exe", args: ["url.dll,FileProtocolHandler", u] },
  ]);
});

void test("links: a failed or unsupported opener is reported, not thrown", async () => {
  const failed = linksSetup({ fail: true });
  await failed.click(enc("https://example.com/"));
  assert.ok(
    failed.notes.some((n) =>
      n.includes("could not open https://example.com/: boom"),
    ),
  );
  const none = linksSetup({ platform: "aix" });
  await none.click(enc("https://example.com/"));
  assert.deepEqual(none.opened, []);
  assert.ok(none.notes.some((n) => n.includes("no system opener")));
});

void test("links: tui.mouse goes on for the process when unset; an explicit choice is kept and an explicit off is told once", () => {
  linksSetup({ mouse: "unset" });
  assert.deepEqual(FakeSetting.log, ["tui.mouse=true"]);
  linksSetup({ mouse: "on" });
  assert.deepEqual(FakeSetting.log, []);
  const off = linksSetup({ mouse: "off" });
  assert.deepEqual(FakeSetting.log, []);
  off.handlers.session_start?.({}, off.ctx);
  assert.equal(
    off.notes.filter((n) => n.includes("omp config set tui.mouse true")).length,
    1,
  );
});

void test("links: an OMP without link schemes keeps web links as they are and leaves tui.mouse alone", async () => {
  const l = linksSetup({ schemes: false, mouse: "unset" });
  assert.deepEqual(FakeSetting.log, []);
  assert.equal(l.draw("[the docs](https://example.com/d)"), undefined);
  await l.click(enc("https://example.com/"));
  assert.deepEqual(l.opened, []);
});
