import assert from "node:assert/strict";
import { test } from "node:test";
import { evaluateCommand } from "./engine.mjs";
import { rules } from "./rules.mjs";
import type { RunFacts } from "./types.mjs";

function defined<T>(value: T | undefined | null): T {
  if (value === undefined || value === null)
    throw new Error("Missing expected value");
  return value;
}

const fresh = () => ({ reminded: new Set<string>() });
const calm = { load1: 2, freeGb: 100 };

void test("run: gh that cannot be read is denied whenever a run is active, labels or not (run contract v3)", () => {
  const run = (command: string, facts: RunFacts | null) =>
    evaluateCommand({ command, state: fresh(), host: calm, run: facts, rules });
  const hidden = run("GH issue edit 1 --add-label x", {});
  assert.equal(hidden.action, "deny");
  assert.equal(hidden.rule, "run-label");
  assert.match(defined(hidden.reason), /spell `gh` literally/);
  const unseen = run("gh stack push", {});
  assert.equal(unseen.rule, "run-label");
  assert.match(defined(unseen.reason), /alias or extension/);
  assert.equal(run("gh issue list", {}).action, "allow");
  assert.notEqual(run("gh stack push", null).rule, "run-label");
});

void test("run: the registered labels are named in the deny, and only a registered label is", () => {
  const facts: RunFacts = {
    labels: {
      approval: "go-ahead",
      takeover: "hand-over",
      protected: ["acme-parked"],
    },
  };
  const run = (command: string) =>
    evaluateCommand({ command, state: fresh(), host: calm, run: facts, rules });
  for (const name of ["go-ahead", "hand-over", "acme-parked"]) {
    const d = run(`gh issue edit 1 --add-label ${name}`);
    assert.equal(d.rule, "run-label", name);
    assert.ok(
      defined(d.reason).includes(
        `The \`${name}\` label is registered for this run`,
      ),
    );
    assert.match(defined(d.reason), /owner's/);
  }
  assert.equal(run("gh issue edit 1 --add-label agent-ok").action, "allow");
});

void test("run: run-config only with an unsure registration", () => {
  const run = (facts: RunFacts | null) =>
    evaluateCommand({
      command: "gh issue edit 1 --add-label ship-it",
      state: fresh(),
      host: calm,
      run: facts,
      rules,
    });
  const d = run({ unsure: true });
  assert.equal(d.rule, "run-config");
  assert.match(
    defined(d.reason),
    /until the registration names its labels; ask on the ticket/,
  );
  assert.equal(run({}).action, "allow");
  assert.equal(run({ labels: { approval: "go-ahead" } }).action, "allow");
});

void test("run: the .github floor is always protected, a registration adds to it and its exemption waives only its own globs", () => {
  const run = (command: string, facts: RunFacts) =>
    evaluateCommand({ command, state: fresh(), host: calm, run: facts, rules });
  const facts: RunFacts = {
    protect: {
      root: "/r",
      cwd: "/r",
      registered: ["out/**"],
      exempt: ["out/runs/*/*/**", ".github/**"],
      extra: ["infra/**"],
    },
  };
  assert.equal(run("echo x > .github/a", facts).rule, "protected-path");
  assert.equal(run("echo x > out/a", facts).rule, "protected-path");
  assert.equal(run("echo x > out/runs/1/r/a", facts).action, "allow");
  assert.equal(run("echo x > infra/a", facts).rule, "protected-path");
  // An exemption never waives a AGENT_RUN_PROTECTED_PATHS glob.
  const extraOverlap: RunFacts = {
    protect: {
      root: "/r",
      cwd: "/r",
      registered: ["out/**"],
      exempt: ["out/runs/*/*/**"],
      extra: ["out/runs/*/*/secret/**"],
    },
  };
  assert.equal(
    run("echo x > out/runs/1/r/secret/a", extraOverlap).rule,
    "protected-path",
  );
  assert.equal(run("echo x > out/runs/1/r/a", extraOverlap).action, "allow");
  const d = run("echo x > .github/a", facts);
  assert.match(
    defined(d.reason),
    /A run must not change a protected path \(CI, or one its runner registered\)/,
  );
});
