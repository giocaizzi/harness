import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, existsSync, statfsSync } from "node:fs";
import { tmpdir, loadavg } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { takeLock, hostStrain } from "../runtime/handlers/stop/green-state.mjs";


const tmp = (): string => mkdtempSync(join(tmpdir(), "guard-test-"));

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
