import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { gateFailClosed } from "../runtime/handlers/stop/result-gate.mjs";
import type { HookInput } from "../runtime/types.mjs";

const tmp = (): string => mkdtempSync(join(tmpdir(), "guard-test-"));
const LINT_ROOT = fileURLToPath(new URL("./.lint-test/", import.meta.url));

// The result gate. A registered run needs a trusted manifest: written to its own temp dir and made out of reach
// through the PrepareOptions probes (OUT_OF_REACH), as hooks/registration.test.mts does.
const TEMPLATE = ".acme/runs/{ticket_number}/result.json";
const RESULT_REL = ".acme/runs/12/result.json";

const gateRepo = (result?: unknown, rel: string = RESULT_REL): string => {
  const repo = tmp();
  execFileSync("git", ["init", "-q", repo]);
  if (result !== undefined) {
    mkdirSync(dirname(join(repo, rel)), { recursive: true });
    writeFileSync(
      join(repo, rel),
      typeof result === "string" ? result : JSON.stringify(result),
    );
  }
  process.env.CLAUDE_PLUGIN_DATA = tmp();
  return repo;
};

const OUT_OF_REACH = {
  writable: () => false,
  owner: () => false,
  readOnlyMount: () => false,
};
const manifest = (
  result: Record<string, unknown> | null = { file: TEMPLATE },
): string => {
  const p = join(tmp(), "run.json");
  writeFileSync(
    p,
    JSON.stringify({
      contract: 3,
      runner: "acme-runner",
      requires: result ? ["result-gate"] : [],
      ...(result ? { result } : {}),
    }),
  );
  return p;
};
const envFor = (
  m: string,
  extra: Record<string, string> = {},
): Record<string, string> => ({
  AGENT_RUN_MANIFEST: m,
  AGENT_RUN_ID: "run-1",
  AGENT_RUN_TICKET: "acme/app#12",
  ...extra,
});
const RUNTIME = envFor(manifest());
const ATTENDED = { ...RUNTIME, AGENT_RUN_MODE: "attended" };

// A checker module written into its own temp dir, and a registration that names it.
const checkerFile = (body: string): string => {
  const p = join(tmp(), "checker.mjs");
  writeFileSync(p, body);
  return p;
};
const passes = "export const resultErrors = () => []";
const strictEnv = (
  checker: string,
  extra: Record<string, string> = {},
): Record<string, string> =>
  envFor(manifest({ file: TEMPLATE, checker }), extra);
const STRICT = strictEnv(checkerFile(passes));

const UNATTENDED_BLOCK =
  /^Run result gate: could not check the result for run run-1 \((.*)\); an unattended run never fails open, so the stop stays blocked\.$/;
after(() => {
  rmSync(LINT_ROOT, { recursive: true, force: true });
});

delete process.env.GUARD_STOP_CHECK;
delete process.env.GUARD_STOP_TIMEOUT_MS;
for (const k of [
  "AGENT_RUN_ID",
  "AGENT_RUN_MANIFEST",
  "AGENT_RUN_TICKET",
  "AGENT_RUN_MODE",
  "GUARD_RESULT_GATE",
]) {
  Reflect.deleteProperty(process.env, k);
}

void test("result gate: a failure in the gate's own failure path still blocks a run", () => {
  // the first read of the payload's session id throws: the fallback decides from the environment alone
  const flaky = (agentId?: string): HookInput => {
    let reads = 0;
    const input: HookInput = { agent_id: agentId };
    Object.defineProperty(input, "session_id", {
      enumerable: true,
      get() {
        reads += 1;
        if (reads === 1) throw new Error("boom");
        return undefined;
      },
    });
    return input;
  };
  const internal =
    "Run result gate: could not check the result for this run (internal error); the stop stays blocked.";
  for (const env of [
    RUNTIME,
    { AGENT_RUN_ID: "r" },
    { AGENT_RUN_MANIFEST: "/m.json" },
  ]) {
    assert.equal(gateFailClosed(env, flaky(), "why"), internal);
  }
  assert.equal(gateFailClosed({}, flaky(), "why"), null);
  assert.equal(gateFailClosed(RUNTIME, flaky("a"), "why"), null);
});

void test("result gate: gateFailClosed blocks an unattended or strict run, and nothing else", () => {
  const opts = { ...OUT_OF_REACH, dataDir: tmp() };
  assert.match(
    gateFailClosed(RUNTIME, { cwd: "x" }, "x", opts) ?? "",
    UNATTENDED_BLOCK,
  );
  assert.match(
    gateFailClosed(STRICT, { cwd: "x" }, "x", opts) ?? "",
    /^Run result gate: could not check the result for run run-1 \(x\); the registration names a result checker, so the stop stays blocked\.$/,
  );
  assert.equal(gateFailClosed(ATTENDED, { cwd: "x" }, "x", opts), null);
  assert.equal(
    gateFailClosed({ ...RUNTIME, GUARD_RESULT_GATE: "off" }, {}, "x", opts),
    null,
  );
  assert.equal(gateFailClosed(envFor(manifest(null)), {}, "x", opts), null);
  assert.equal(gateFailClosed(RUNTIME, { agent_id: "a" }, "x", opts), null);
  assert.equal(gateFailClosed({}, {}, "x", opts), null);
  // a failed registration blocks whatever the switch says
  assert.match(
    gateFailClosed(
      { AGENT_RUN_ID: "r", GUARD_RESULT_GATE: "off" },
      {},
      "x",
      opts,
    ) ?? "",
    /^Run registration failed: AGENT_RUN_ID is set but AGENT_RUN_MANIFEST is not/,
  );
  // a payload that is not an object counts as an empty one
  for (const bad of [null, 5, [], "x"]) {
    assert.match(
      gateFailClosed(STRICT, bad as never, "x", opts) ?? "",
      /could not check the result for run run-1/,
    );
  }
});

void test("result gate: gateFailClosed caps a failed registration like the gate: two blocks per session, then none", () => {
  try {
    gateRepo();
    const env = { AGENT_RUN_ID: "run-1" };
    const input = { cwd: "x", session_id: "s-crash" };
    const out = [1, 2, 3, 4].map((): string | null =>
      gateFailClosed(env, input, "why"),
    );
    assert.match(
      out[0] ?? "",
      /^Run registration failed: .* \(block 1 of 2\)$/,
    );
    assert.match(out[1] ?? "", / \(block 2 of 2\)$/);
    assert.equal(out[2], null);
    assert.equal(out[3], null);
    // a counter that cannot be written still blocks
    process.env.CLAUDE_PLUGIN_DATA = join(tmp(), "file");
    writeFileSync(process.env.CLAUDE_PLUGIN_DATA, "");
    assert.match(
      gateFailClosed(env, { cwd: "x", session_id: "s-nowrite" }, "why") ?? "",
      /block 1 of 2/,
    );
  } finally {
    delete process.env.CLAUDE_PLUGIN_DATA;
  }
});
