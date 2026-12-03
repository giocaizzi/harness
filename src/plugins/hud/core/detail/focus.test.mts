import assert from "node:assert/strict";
import { test } from "node:test";
import { diffStat, focusSummary } from "./focus.mjs";

void test("a run reads as one line, kinds in the order they first ran, with the failures counted", () => {
  assert.equal(
    focusSummary([
      { tool: "grep", status: "ok" },
      { tool: "read", status: "ok", paths: ["a"] },
      { tool: "read", status: "ok", paths: ["b"] },
      { tool: "glob", status: "ok" },
      { tool: "read", status: "ok", paths: ["c"] },
      { tool: "bash", status: "failed" },
    ]),
    "Searched for 2 patterns, read 3 files, ran 1 shell command · 1 failed",
  );
});

void test("files count once however often they are read or edited; edits carry the run's diffstat", () => {
  assert.equal(
    focusSummary([
      { tool: "edit", status: "ok", paths: ["a"], added: 3, removed: 1 },
      { tool: "edit", status: "ok", paths: ["a", "b"], added: 8, removed: 4 },
      { tool: "read", status: "ok", paths: ["a"] },
      { tool: "read", status: "ok", paths: ["a"] },
    ]),
    "Edited 2 files +11 -5, read 1 file",
  );
});

void test("a call still running marks the line; unknown tools are named", () => {
  assert.equal(
    focusSummary([
      { tool: "lsp", status: "ok" },
      { tool: "lsp", status: "failed" },
      { tool: "bash", status: "running" },
    ]),
    "Called lsp 2 times, ran 1 shell command… · 1 failed",
  );
  assert.equal(focusSummary([]), "");
});

void test("diffStat counts added and removed lines, not file headers", () => {
  assert.deepEqual(
    diffStat("--- a/x\n+++ b/x\n@@ -1,2 +1,2 @@\n-old\n+new\n+more\n same"),
    { added: 2, removed: 1 },
  );
});
