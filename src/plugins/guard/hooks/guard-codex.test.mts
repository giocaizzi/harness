import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { CODEX_RULES } from "../core/constants.mjs";
import { codexRules } from "../core/engine.mjs";
import { rules } from "../core/rules.mjs";
import type { HostFacts } from "../core/types.mjs";
import { codexAsks, codexReviewer, tail } from "../adapters/codex.mjs";
import { handle } from "../runtime/handlers/handle.mjs";
import { pythonManager } from "../runtime/services/host-facts.mjs";
import type { ExtendedHookInput } from "../runtime/handlers/handle.mjs";
import type { GuardDeps, HandleResult } from "../runtime/handlers/respond.mjs";
import type {
  HookSpecificOutput,
  HookOutputPayload,
} from "../runtime/types.mjs";

const calm = async (): Promise<HostFacts> => {
  await Promise.resolve();
  return { load1: 1, freeGb: 100 };
};

const setup = (
  deps: Partial<GuardDeps> = {},
): ((input: ExtendedHookInput) => Promise<HandleResult>) => {
  const dataDir = mkdtempSync(join(tmpdir(), "guard-test-"));
  return (input) =>
    handle(
      { session_id: "s1", cwd: "/", ...input },
      {
        dataDir,
        env: {},
        hostFacts: calm,
        run: async () => {
          await Promise.resolve();
          return null;
        },
        pythonManager,
        ...deps,
      },
    );
};

const pre = (tool_name: string, command: string): ExtendedHookInput => ({
  hook_event_name: "PreToolUse",
  tool_name,
  tool_input: { command },
});

const decision = (out: HandleResult): HookSpecificOutput | undefined => {
  if (!out.stdout) return undefined;
  const parsed = JSON.parse(out.stdout) as HookOutputPayload;
  return parsed.hookSpecificOutput;
};

const turnContext = (reviewer: string): string =>
  JSON.stringify({
    type: "turn_context",
    payload: {
      approval_policy: "on-request",
      approvals_reviewer: reviewer,
    },
  }) + "\n";

const transcript = (...lines: readonly string[]): string => {
  const file = join(
    mkdtempSync(join(tmpdir(), "codex-rollout-")),
    "rollout.jsonl",
  );
  writeFileSync(file, lines.join(""));
  return file;
};

void test("Codex prompts only with this version of the installed prompt rules", async () => {
  const home = mkdtempSync(join(tmpdir(), "codex-home-"));
  const human = transcript(turnContext("user"));
  assert.equal(codexAsks({ CODEX_HOME: home }, human), null);
  mkdirSync(join(home, "rules"));
  writeFileSync(
    join(home, "rules", CODEX_RULES),
    'prefix_rule(pattern = ["rm", "-r"], decision = "prompt")\n',
  );
  assert.equal(codexAsks({ CODEX_HOME: home }, human), null);
  writeFileSync(join(home, "rules", CODEX_RULES), codexRules(rules));
  const asks = codexAsks({ CODEX_HOME: home }, human);
  if (!asks) {
    assert.fail("asks should not be null");
  }
  assert.equal(asks("git reset --hard", "reset"), true);
  assert.equal(asks("git reset --hard; ls", "reset"), false);
  assert.equal(asks("git reset --hard $NOPE", "reset"), false);
  // Forms Codex runs without consulting its prompt rules (security review of #76): the guard denies them.
  const h = setup({ noAsk: true, nativeAsk: asks });
  for (const command of [
    "rm -r $PWD/victim",
    "rm -r victim*",
    'rm -R "$PWD"/victim',
    "rm -r vic\\tim",
    "rm -r ~/x",
    "git reset --hard $NOPE",
    "git push --force origin $NOPE",
    "terraform apply $NOPE",
  ]) {
    assert.equal(
      decision(await h(pre("Bash", command)))?.permissionDecision,
      "deny",
      command,
    );
  }
});

void test("Codex: only a human approvals reviewer in the latest turn context gets the native ask", () => {
  const home = mkdtempSync(join(tmpdir(), "codex-home-"));
  mkdirSync(join(home, "rules"));
  writeFileSync(join(home, "rules", CODEX_RULES), codexRules(rules));
  assert.notEqual(
    codexAsks({ CODEX_HOME: home }, transcript(turnContext("user"))),
    null,
  );
  // An AI reviewer from any source (config, profile, -c, --approve-for-me) shows here; the latest turn wins.
  assert.equal(
    codexAsks({ CODEX_HOME: home }, transcript(turnContext("auto_review"))),
    null,
  );
  assert.equal(
    codexAsks(
      { CODEX_HOME: home },
      transcript(turnContext("user"), turnContext("guardian_subagent")),
    ),
    null,
  );
  // No turn context, no field, no readable transcript: fail closed.
  assert.equal(
    codexAsks({ CODEX_HOME: home }, transcript('{"type":"session_meta"}\n')),
    null,
  );
  assert.equal(
    codexAsks(
      { CODEX_HOME: home },
      transcript(JSON.stringify({ type: "turn_context", payload: {} }) + "\n"),
    ),
    null,
  );
  assert.equal(
    codexAsks({ CODEX_HOME: home }, join(home, "missing.jsonl")),
    null,
  );
  assert.equal(codexAsks({ CODEX_HOME: home }, undefined), null);
});

void test("Codex's reviewer is read from the rollout's last 256 KB only", () => {
  const dir = mkdtempSync(join(tmpdir(), "guard-test-"));
  const ctx = (reviewer: string): string =>
    JSON.stringify({
      type: "turn_context",
      payload: { approvals_reviewer: reviewer },
    });
  const filler =
    `${JSON.stringify({ type: "event", payload: "x".repeat(1000) })}\n`.repeat(
      400,
    );
  writeFileSync(
    join(dir, "recent.jsonl"),
    `${ctx("agent")}\n${filler}${ctx("user")}\n`,
  );
  writeFileSync(join(dir, "old.jsonl"), `${ctx("user")}\n${filler}`);
  assert.equal(codexReviewer(tail(join(dir, "recent.jsonl"))), "user");
  assert.equal(
    codexReviewer(tail(join(dir, "old.jsonl"))),
    undefined,
    "older than the tail: unknown, so denied",
  );
});
