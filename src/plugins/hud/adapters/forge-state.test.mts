import assert from "node:assert/strict";
import { test } from "node:test";
import { repoOf } from "../core/forge/links.mjs";
import type { ForgeRepoInfo } from "../core/types.mjs";
import { fetchState } from "./forge-state.mjs";

const rawGH = repoOf("git@github.com:o/r.git");
assert.ok(rawGH);
const GH: ForgeRepoInfo = rawGH;
const rawGL = repoOf("https://gitlab.com/group/proj.git");
assert.ok(rawGL);
const GL: ForgeRepoInfo = rawGL;
const rawAZ = repoOf("https://dev.azure.com/acme/web/_git/site");
assert.ok(rawAZ);
const AZ: ForgeRepoInfo = rawAZ;

void test("fetchState: GitHub, GitLab and Azure DevOps CLI answers", async () => {
  const runs: string[] = [];
  const run =
    (out: unknown) =>
    async (argv: string[]): Promise<string> => {
      await Promise.resolve();
      runs.push(argv.join(" "));
      return JSON.stringify(out);
    };
  assert.deepEqual(
    await fetchState(run({ state: "open" }), GH, { sigil: "#", n: "1" }),
    { kind: "issue", state: "open" },
  );
  assert.equal(runs.at(-1), "gh api --hostname github.com repos/o/r/issues/1");
  assert.deepEqual(
    await fetchState(run({ state: "closed", state_reason: "completed" }), GH, {
      sigil: "#",
      n: "47",
    }),
    { kind: "issue", state: "completed" },
  );
  assert.deepEqual(
    await fetchState(
      run({ state: "closed", state_reason: "not_planned" }),
      GH,
      { sigil: "#", n: "48" },
    ),
    { kind: "issue", state: "not_planned" },
  );
  assert.deepEqual(
    await fetchState(run({ state: "closed", state_reason: null }), GH, {
      sigil: "#",
      n: "49",
    }),
    { kind: "issue", state: "completed" },
  );
  assert.deepEqual(
    await fetchState(
      run({ state: "closed", pull_request: { merged_at: "2026-01-01" } }),
      GH,
      { repo: "x/y", sigil: "#", n: "2" },
    ),
    { kind: "pr", state: "merged" },
  );
  assert.equal(runs.at(-1), "gh api --hostname github.com repos/x/y/issues/2");
  assert.deepEqual(
    await fetchState(
      run({ state: "open", draft: true, pull_request: {} }),
      GH,
      { sigil: "#", n: "3" },
    ),
    { kind: "pr", state: "draft" },
  );
  assert.deepEqual(
    await fetchState(
      run({ state: "closed", pull_request: { merged_at: null } }),
      GH,
      { sigil: "#", n: "3" },
    ),
    { kind: "pr", state: "closed" },
  );
  assert.deepEqual(
    await fetchState(run({ state: "merged" }), GL, { sigil: "!", n: "4" }),
    { kind: "pr", state: "merged" },
  );
  assert.equal(
    runs.at(-1),
    "glab api --hostname gitlab.com projects/group%2Fproj/merge_requests/4",
  );
  assert.deepEqual(
    await fetchState(run({ state: "opened", draft: true }), GL, {
      sigil: "!",
      n: "4",
    }),
    { kind: "pr", state: "draft" },
  );
  assert.deepEqual(
    await fetchState(run({ state: "opened" }), GL, { sigil: "#", n: "5" }),
    { kind: "issue", state: "open" },
  );
  assert.deepEqual(
    await fetchState(run({ status: "completed" }), AZ, { sigil: "!", n: "6" }),
    { kind: "pr", state: "merged" },
  );
  assert.equal(
    runs.at(-1),
    "az repos pr show --id 6 --org https://dev.azure.com/acme --output json",
  );
  assert.deepEqual(
    await fetchState(run({ status: "active", isDraft: true }), AZ, {
      sigil: "!",
      n: "6",
    }),
    { kind: "pr", state: "draft" },
  );
  assert.deepEqual(
    await fetchState(run({ fields: { "System.State": "Done" } }), AZ, {
      sigil: "AB#",
      n: "7",
    }),
    { kind: "workitem", state: "closed" },
  );
  assert.deepEqual(
    await fetchState(run({ fields: { "System.State": "Active" } }), AZ, {
      sigil: "#",
      n: "7",
    }),
    { kind: "workitem", state: "open" },
  );
  assert.equal(
    await fetchState(
      async () => {
        await Promise.resolve();
        return null;
      },
      GH,
      { sigil: "#", n: "1" },
    ),
    null,
  ); // no gh, no auth
  assert.equal(
    await fetchState(
      async () => {
        await Promise.resolve();
        return "not json";
      },
      GH,
      { sigil: "#", n: "1" },
    ),
    null,
  );
});
