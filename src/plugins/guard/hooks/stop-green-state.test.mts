import assert from "node:assert/strict";
import type { SpawnSyncReturns } from "node:child_process";
import {
  mkdtempSync,
  rmSync,
  writeFileSync,
  existsSync,
  statfsSync,
} from "node:fs";
import { tmpdir, loadavg } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import type { SyncRunner } from "../runtime/handlers/stop/runner.mjs";
import {
  changes,
  lastGreen,
  markGreen,
  takeLock,
  hostStrain,
} from "../runtime/handlers/stop/green-state.mjs";

const tmp = (): string => mkdtempSync(join(tmpdir(), "guard-test-"));
const LINT_ROOT = fileURLToPath(new URL("./.lint-test/", import.meta.url));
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

void test("stop: of two stops taking over a dead holder's lock, only one wins", () => {
  const file = join(tmp(), "x.lock");
  writeFileSync(file, "999999999");
  const first = takeLock(file);
  const second = takeLock(file);
  assert.equal(typeof first, "function");
  assert.equal(second, null);
  first?.();
  assert.equal(existsSync(file), false);
});

void test("stop: changes uses only the remaining finite git budget", () => {
  let now = 0;
  const timeouts: number[] = [];
  const run: SyncRunner = (_cmd, args, opts) => {
    const timeout =
      opts &&
      typeof opts === "object" &&
      "timeout" in opts &&
      typeof opts.timeout === "number"
        ? opts.timeout
        : undefined;
    if (timeout !== undefined) timeouts.push(timeout);
    now += 15;
    return {
      status: 0,
      stdout: args[0] === "rev-parse" ? "/r" : "",
      stderr: "",
    } as unknown as SpawnSyncReturns<string>;
  };
  assert.equal(
    changes("/r", undefined, run, 25, () => now),
    null,
  );
  assert.deepEqual(timeouts, [25, 10]);
});

void test("stop: an expired markGreen git call does not cache a green state", () => {
  const cwd = "/r";
  const previous = process.env.CLAUDE_PLUGIN_DATA;
  process.env.CLAUDE_PLUGIN_DATA = tmp();
  let now = 0;
  let timeout: number | undefined;
  const run: SyncRunner = (_cmd, _args, opts) => {
    if (
      opts &&
      typeof opts === "object" &&
      "timeout" in opts &&
      typeof opts.timeout === "number"
    ) {
      timeout = opts.timeout;
      now += opts.timeout;
    }
    return {
      status: 0,
      stdout: "head",
      stderr: "",
    } as unknown as SpawnSyncReturns<string>;
  };
  try {
    markGreen(cwd, "fingerprint", run, 20, () => now);
    assert.equal(timeout, 20);
    assert.equal(lastGreen(cwd).fp, undefined);
  } finally {
    if (previous === undefined) {
      delete process.env.CLAUDE_PLUGIN_DATA;
    } else {
      process.env.CLAUDE_PLUGIN_DATA = previous;
    }
  }
});

void test("stop: the strain check reads its caps and off switch from the given environment", () => {
  const cwd = tmp();
  const calm = { GUARD_HOST_LOAD_CAP: "999999" };
  const forced = { GUARD_HOST_DISK_FLOOR_GB: "999999999" };
  assert.equal(hostStrain(cwd, { GUARD_HOST_CHECK: "off", ...forced }), null);
  assert.equal(typeof hostStrain(cwd, forced), "string");
  assert.match(hostStrain(cwd, { ...calm, ...forced }) ?? "", /GB free$/);
  if (process.platform !== "win32" && (loadavg()[0] ?? 0) > 0.0001) {
    assert.match(
      hostStrain(cwd, { GUARD_HOST_LOAD_CAP: "0.0001" }) ?? "",
      /^load /,
    );
  }
  const fs = statfsSync(cwd);
  if ((fs.bavail * fs.bsize) / 1073741824 > 20) {
    assert.equal(
      hostStrain(cwd, { ...calm, GUARD_HOST_DISK_FLOOR_GB: "abc" }),
      null,
    );
  }
});
