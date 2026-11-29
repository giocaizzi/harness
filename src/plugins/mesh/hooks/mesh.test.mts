import assert from "node:assert/strict";
import { test } from "node:test";

import { harnessOf } from "./mesh.mjs";

void test("harnessOf: the flag wins; Copilot CLI is told from Claude Code although it sets both", () => {
  assert.equal(
    harnessOf(["--harness=codex"], { CLAUDE_PLUGIN_DATA: "/d" }),
    "codex",
  );
  assert.equal(
    harnessOf(["--harness=bogus"], { CLAUDE_PLUGIN_DATA: "/d" }),
    "claude",
  );
  assert.equal(
    harnessOf([], { CLAUDE_PLUGIN_DATA: "/d", COPILOT_PLUGIN_DATA: "/c" }),
    "copilot",
  );
  assert.equal(harnessOf([], { CLAUDE_PLUGIN_DATA: "/d" }), "claude");
  assert.equal(harnessOf([], { CLAUDE_PLUGIN_ROOT: "/r" }), "vscode");
  assert.equal(harnessOf([], {}), "claude");
});
