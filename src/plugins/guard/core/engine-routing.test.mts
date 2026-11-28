import assert from "node:assert/strict";
import { test } from "node:test";
import { evaluateRouting } from "./engine.mjs";
import { rules } from "./rules.mjs";

function defined<T>(value: T | undefined | null): T {
  if (value === undefined || value === null)
    throw new Error("Missing expected value");
  return value;
}

const fresh = () => ({ reminded: new Set<string>() });

function tuple<T extends unknown[]>(...values: T): T {
  return values;
}

void test("a spawn that bypasses the typed agents gets one routing hint per case and session", () => {
  const rule = (
    type?: unknown,
    model?: unknown,
    state = fresh(),
    effort?: unknown,
    tool?: string,
  ) => evaluateRouting({ type, model, effort, tool, state, rules }).rule;
  assert.equal(rule("Plan"), "routing-plan");
  assert.equal(rule("general-purpose", "opus"), "routing-model");
  assert.equal(rule(undefined, "claude-opus-5-5"), "routing-model");
  assert.equal(rule("claude", "fable"), "routing-model");
  assert.equal(rule("general-purpose", "gpt-6.1-sol"), "routing-model");
  assert.equal(rule("default", "gpt-6-astra"), "routing-model"); // Codex
  // An untyped spawn without a model inherits the session's: use a typed agent.
  assert.equal(rule("general-purpose"), "routing-untyped");
  assert.equal(rule("default"), "routing-untyped");
  assert.match(
    defined(
      evaluateRouting({ type: "general-purpose", state: fresh(), rules })
        .context,
    ),
    /runs on `CLAUDE_CODE_SUBAGENT_MODEL` or the session's model.*scout` for lookups, `dev-tools:worker` for routine edits, `dev-tools:driver` for judgement/,
  );
  // A typed agent's model or effort override, in any plugin, bare names included.
  assert.equal(rule("dev-tools:driver", "opus"), "routing-override");
  assert.equal(rule("scout", "haiku"), "routing-override");
  assert.equal(rule("foundations:api-reviewer", "opus"), "routing-override");
  assert.equal(rule("api-reviewer", "opus"), "routing-override");
  assert.equal(
    rule("dev-tools:driver", undefined, fresh(), "high"),
    "routing-override",
  );
  assert.equal(
    rule("dev-tools:reviewer", undefined, fresh(), "max"),
    "routing-override",
  );
  assert.match(
    defined(
      evaluateRouting({
        type: "scout",
        model: "opus",
        effort: "high",
        state: fresh(),
        rules,
      }).context,
    ),
    /`model: opus` and `effort: high` overrides it\. Drop them from the spawn/,
  );
  assert.match(
    defined(
      evaluateRouting({ type: "scout", model: "opus", state: fresh(), rules })
        .context,
    ),
    /Drop it from the spawn \(/,
  );
  // Codex: dev-tools worker registers as dev-tools-worker; the bare `worker` there is Codex's built-in role.
  assert.equal(
    rule("dev-tools-worker", "gpt-6-luna", fresh(), undefined, "spawn_agent"),
    "routing-override",
  );
  assert.equal(
    rule("worker", "gpt-6-luna", fresh(), undefined, "spawn_agent"),
    undefined,
  );
  assert.equal(
    rule("worker", "opus", fresh(), undefined, "task"),
    "routing-override",
  ); // opencode's bare name is ours
  // Routed as the skill says: a typed agent without overrides, the two allowed ones, an untyped unit on Sonnet.
  assert.equal(rule("dev-tools:driver"), undefined);
  assert.equal(rule("general-purpose", "sonnet"), undefined);
  // A plugin no longer in the routing table has no routing: factory:verifier is no typed agent here.
  assert.equal(rule("factory:verifier", "haiku"), undefined);
  assert.equal(
    evaluateRouting({
      type: "factory:verifier",
      model: "haiku",
      state: fresh(),
      rules,
    }).rule,
    undefined,
  );
  // Full model names: Copilot CLI, VS Code, a Claude id.
  for (const m of ["claude-opus-4.7", "Claude Opus 4.7 (copilot)"])
    assert.equal(rule("dev-tools:reviewer", m, fresh(), "high"), undefined, m);
  assert.equal(
    rule("dev-tools:reviewer", "Claude Haiku 4.5 (copilot)"),
    "routing-override",
  );
  assert.equal(
    rule("dev-tools:reviewer", undefined, fresh(), "high"),
    undefined,
  );
  // The reviewer: routine tier as defined; a sensitive review raises it to Opus, only together with effort high.
  assert.equal(rule("dev-tools:reviewer", "opus", fresh(), "high"), undefined);
  assert.equal(rule("reviewer", "claude-opus-5-5", fresh(), "high"), undefined);
  assert.equal(rule("dev-tools:reviewer", "opus"), "routing-override");
  assert.equal(
    rule("dev-tools:reviewer", "opus", fresh(), "medium"),
    "routing-override",
  );
  assert.equal(
    rule("dev-tools:reviewer", "sonnet", fresh(), "high"),
    "routing-override",
  );
  assert.equal(
    rule("dev-tools:reviewer", "fable", fresh(), "high"),
    "routing-override",
  );
  assert.match(
    defined(
      evaluateRouting({
        type: "dev-tools:reviewer",
        model: "opus",
        effort: "medium",
        state: fresh(),
        rules,
      }).context,
    ),
    /`model: opus` without `effort: high` overrides it/,
  );
  assert.match(
    defined(
      evaluateRouting({
        type: "dev-tools:reviewer",
        model: "sonnet",
        state: fresh(),
        rules,
      }).context,
    ),
    /spawn's `model: sonnet` overrides it/,
  );
  assert.equal(rule("Explore", "opus"), undefined);
  assert.equal(rule("other:scout", "opus"), undefined); // another plugin's agent
  assert.equal(rule(undefined), undefined); // a Codex fork
  const state = fresh();
  assert.equal(rule("Plan", undefined, state), "routing-plan");
  assert.equal(rule("Plan", undefined, state), undefined); // once
  assert.equal(rule("general-purpose", "opus", state), "routing-model"); // another case still hints
  assert.match(
    defined(evaluateRouting({ type: "Plan", state: fresh(), rules }).context),
    /^Routing hint: .*dev-tools:driver.*plan-only brief.*\(`subagent-orchestration`\)\.$/,
  );
});

void test("a malformed spawn (non-string type or model) never throws and gets no decision", () => {
  for (const [type, model] of [
    tuple(null, null),
    tuple(42, {}),
    tuple({}, 7),
    tuple([], ["opus"]),
    tuple(true, false),
  ]) {
    assert.equal(
      evaluateRouting({ type, model, effort: model, state: fresh(), rules })
        .action,
      "allow",
      JSON.stringify([type, model]),
    );
  }
});
