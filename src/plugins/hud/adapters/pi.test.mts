import { test } from "node:test";
import assert from "node:assert/strict";
import hudExtension, {
  PI_DEFAULTS,
  piFacts,
  piOptions,
  rewriteMessage,
} from "./pi.mjs";
import { readRepo } from "./repo-facts.mjs";
import { repoOf } from "../core/forge/links.mjs";
import { createFacts } from "../core/rewrite/facts.mjs";
import type { PiMessage } from "./pi.mjs";

void test("rewriteMessage: text blocks of an assistant message are rewritten; other roles and blocks are left alone", () => {
  const msg: PiMessage = {
    role: "assistant",
    content: [
      { type: "thinking", thinking: "x" },
      { type: "text", text: "fixed x" },
    ],
  };
  const out = rewriteMessage(msg, (t) => t.replace(/x$/, "y"));
  assert.ok(out);
  assert.equal(out.content[0], msg.content[0]);
  assert.equal(out.content[1]?.text, "fixed y");
  assert.equal(
    rewriteMessage(
      { role: "user", content: [{ type: "text", text: "x" }] },
      () => "y",
    ),
    null,
  );
  assert.equal(
    rewriteMessage(
      { role: "assistant", content: [{ type: "text", text: "none" }] },
      (t) => t,
    ),
    null,
  );
});

void test("piOptions: hud.json in the config dir over the pi defaults; none or broken JSON gives the defaults", () => {
  const seen: string[] = [];
  const read = (p: string): string => {
    seen.push(p);
    return '{"editor":"zed","replyTimes":"on"}';
  };
  assert.deepEqual(piOptions({ PI_CODING_AGENT_DIR: "/cfg" }, read), {
    replyTimes: "on",
    editor: "zed",
  });
  assert.match(seen[0] ?? "", /cfg[\/\\]hud\.json$/);
  piOptions({ HOME: "/h" }, read);
  assert.match(seen[1] ?? "", /h[\/\\]\.pi[\/\\]agent[\/\\]hud\.json$/);
  assert.deepEqual(
    piOptions({ HOME: "/h" }, () => "not json"),
    PI_DEFAULTS,
  );
  assert.deepEqual(
    piOptions({ HOME: "/h" }, () => {
      throw new Error("ENOENT");
    }),
    PI_DEFAULTS,
  );
});

void test("piFacts: stat, commit and state through node and the runner", async () => {
  const calls: string[][] = [];
  const f = piFacts("/repo", async (argv, cwd) => {
    await Promise.resolve();
    calls.push([argv.join(" "), cwd ?? ""]);
    return argv[1] === "cat-file" && argv[3] === "abc1234^{commit}" ? "" : null;
  });
  f.stat(import.meta.dirname);
  f.stat("/no/such/path/here");
  f.commit("abc1234");
  f.commit("def5678");
  await f.settle();
  assert.equal(f.stat(import.meta.dirname), "dir");
  assert.equal(f.stat("/no/such/path/here"), null);
  assert.equal(f.commit("abc1234"), true);
  assert.equal(f.commit("def5678"), false);
  assert.deepEqual(calls[0], ["git cat-file -e abc1234^{commit}", "/repo"]);
});

void test("message_end rewrites the reply once the repo is read; without a UI that takes links only secrets are masked", async () => {
  const handlers: Record<
    string,
    (e: Record<string, unknown>, ctx: Record<string, unknown>) => unknown
  > = {};
  const origin = repoOf("git@github.com:o/r.git");
  let links = true;
  const facts = () =>
    createFacts({
      state: async () => {
        await Promise.resolve();
        return { kind: "pr", state: "merged" };
      },
    });
  hudExtension(
    {
      on: (e, fn) => {
        handlers[e] = fn;
      },
    },
    {
      readRepo: async () => {
        await Promise.resolve();
        return { ahead: 0, behind: 0, changes: null, pr: null, links: origin };
      },
      hyperlinks: async () => {
        await Promise.resolve();
        return links;
      },
      options: {},
      env: {},
      facts,
    },
  );
  const ctx = {
    hasUI: true,
    cwd: "/r",
  };
  handlers.session_start?.({}, ctx);
  await new Promise((r) => setTimeout(r, 0));
  const e = {
    message: {
      role: "assistant",
      content: [
        { type: "text", text: "see #3, key ghp_abcdefghijklmnopqrstuvwx1234" },
      ],
    },
  };
  const res = (await handlers.message_end?.(e, ctx)) as { message: PiMessage };
  const text = (res.message.content[0] as { text: string }).text;
  assert.match(text, /\[ #3\]\(https:\/\/github\.com\/o\/r\/issues\/3\)/);
  assert.match(text, / ghp_••••••••/);
  assert.doesNotMatch(text, /[]/);
  const plainRes = (await handlers.message_end?.(e, {
    ...ctx,
    hasUI: false,
  })) as { message: PiMessage };
  const plain = (plainRes.message.content[0] as { text: string }).text;
  assert.equal(plain, "see #3, key ghp_••••••••");
  links = false;
  const res3 = (await handlers.message_end?.(e, ctx)) as { message: PiMessage };
  assert.equal((res3.message.content[0] as { text: string }).text, plain);
  assert.equal(
    await handlers.message_end?.(
      {
        message: {
          role: "assistant",
          content: [{ type: "text", text: "see #3" }],
        },
      },
      { ...ctx, hasUI: false },
    ),
    undefined,
  );
});

void test("before_agent_start adds the rule for references of other repositories once, after the repo is read", async () => {
  const handlers: Record<
    string,
    (e: Record<string, unknown>, ctx: Record<string, unknown>) => unknown
  > = {};
  hudExtension(
    {
      on: (e, fn) => {
        handlers[e] = fn;
      },
    },
    {
      readRepo: async () => {
        await Promise.resolve();
        return {
          ahead: 0,
          behind: 0,
          changes: null,
          pr: null,
          links: repoOf("git@github.com:o/r.git"),
        };
      },
      options: {},
      env: {},
    },
  );
  const e: Record<string, unknown> = { systemPromptOptions: {} };
  handlers.before_agent_start?.(e, {});
  const spo = e.systemPromptOptions as { promptGuidelines?: string[] };
  assert.equal(spo.promptGuidelines, undefined);
  handlers.session_start?.({}, { hasUI: false, cwd: "/r" });
  await new Promise((r) => setTimeout(r, 0));
  handlers.before_agent_start?.(e, {});
  handlers.before_agent_start?.(e, {});
  const updatedSpo = e.systemPromptOptions as { promptGuidelines?: string[] };
  const guidelines = updatedSpo.promptGuidelines ?? [];
  assert.equal(guidelines.length, 1);
  assert.match(
    guidelines[0] ?? "",
    /bare `#N` means an issue or pull request of o\/r.*write `owner\/repo#N`/,
  );
});

void test("/refresh-refs makes the next reply look its references up again", async () => {
  const handlers: Record<
    string,
    (e: Record<string, unknown>, ctx: Record<string, unknown>) => unknown
  > = {};
  const commands: Record<
    string,
    { handler: (args: string, ctx: Record<string, unknown>) => Promise<void> }
  > = {};
  let made = 0;
  const facts = () => {
    made++;
    return createFacts({
      state: async () => {
        await Promise.resolve();
        return { kind: "pr", state: "merged" };
      },
    });
  };
  hudExtension(
    {
      on: (e, fn) => {
        handlers[e] = fn;
      },
      registerCommand: (n, c) => {
        commands[n] = c;
      },
    },
    {
      readRepo: async () => {
        await Promise.resolve();
        return {
          ahead: 0,
          behind: 0,
          changes: null,
          pr: null,
          links: repoOf("git@github.com:o/r.git"),
        };
      },
      hyperlinks: async () => {
        await Promise.resolve();
        return true;
      },
      options: {},
      env: {},
      facts,
    },
  );
  const ctx = {
    hasUI: true,
    cwd: "/r",
    ui: {
      notify: () => {
        /* noop */
      },
    },
  };
  handlers.session_start?.({}, ctx);
  await new Promise((r) => setTimeout(r, 0));
  const e = {
    message: { role: "assistant", content: [{ type: "text", text: "see #3" }] },
  };
  await handlers.message_end?.(e, ctx);
  await handlers.message_end?.(e, ctx);
  assert.equal(made, 1);
  await commands["refresh-refs"]?.handler("", ctx);
  await handlers.message_end?.(e, ctx);
  assert.equal(made, 2);
});

void test("readRepo: the GitHub PR and git counts through the injected runner", async () => {
  const out: Record<string, string> = {
    "git remote get-url origin": "git@github.com:o/r.git\n",
    "gh pr view --json number,url,state,statusCheckRollup": JSON.stringify({
      number: 9,
      state: "OPEN",
      statusCheckRollup: [{ conclusion: "SUCCESS", status: "COMPLETED" }],
    }),
    "git rev-list --left-right --count @{u}...HEAD": "0\t1\n",
  };
  const r = await readRepo("/x", async (argv) => {
    await Promise.resolve();
    return out[argv.join(" ")] ?? null;
  });
  assert.ok(r.pr);
  assert.equal(r.pr.number, 9);
  assert.equal(r.pr.ci, "pass");
  assert.equal(r.ahead, 1);
});

void test("no footer: only the repo, prompt and reply handlers are registered, and a session start draws nothing", async () => {
  const handlers: Record<
    string,
    (e: Record<string, unknown>, ctx: Record<string, unknown>) => unknown
  > = {};
  let reads = 0;
  hudExtension(
    {
      on: (e, fn) => {
        handlers[e] = fn;
      },
    },
    {
      readRepo: async () => {
        await Promise.resolve();
        reads += 1;
        return null as never;
      },
    },
  );
  assert.deepEqual(Object.keys(handlers).sort(), [
    "agent_settled",
    "before_agent_start",
    "message_end",
    "session_start",
  ]);
  const ctx = {
    hasUI: true,
    ui: {
      setStatus: () => {
        assert.fail("hud must not set a status");
      },
    },
  };
  handlers.session_start?.({}, ctx);
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(reads, 1);
});
