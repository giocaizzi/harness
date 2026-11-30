import { test } from "node:test";
import assert from "node:assert/strict";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createGh } from "./gh.mjs";

const posix = process.platform !== "win32";

const alive = (pid: number): boolean => {
  try {
    process.kill(-pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** Strict xfail: passes while `body` still fails; once the bug is fixed it fails, so the marker gets removed. */
function xfail(name: string, body: () => Promise<void>): void {
  void test(`xfail: ${name}`, { skip: !posix }, async () => {
    try {
      await body();
    } catch {
      return;
    }
    assert.fail("the bug is fixed: turn this xfail into a plain test");
  });
}

xfail(
  "stopAll also stops a gh started while it waits, so a signal leaves no gh behind",
  async () => {
    // ci-watch's signal handler calls stopAll, then exits. stopAll takes the running set when it is called and waits
    // up to 1 s for each tree; the watch keeps going meanwhile and can start its next gh, which nothing stops: it
    // outlives ci-watch in its own process group. CI's "SIGTERM stops the watch with 143 and the running gh with it"
    // fails on that race (run 46436076056, make-check: a surviving gh pid).
    const dir = mkdtempSync(join(tmpdir(), "ci-watch-gh-"));
    const pids = join(dir, "pids");
    writeFileSync(
      join(dir, "gh"),
      `#!/bin/sh\ntrap '' TERM\necho $$ >> "${pids}"\nwhile :; do sleep 1; done\n`,
    );
    chmodSync(join(dir, "gh"), 0o755);
    const gh = createGh({ PATH: dir }, process.platform);
    assert.ok(gh);
    const started = (): number[] =>
      existsSync(pids)
        ? readFileSync(pids, "utf8").split("\n").filter(Boolean).map(Number)
        : [];
    const pause = (ms: number): Promise<void> =>
      new Promise((r) => setTimeout(r, ms));
    void gh.run(["api", "first"], Date.now() + 60_000);
    for (let i = 0; i < 100 && started().length < 1; i++) await pause(50);
    assert.equal(started().length, 1, "the first gh never started");
    const stopping = gh.stopAll();
    // A fix may also refuse to start it: then no second pid is written.
    void gh.run(["api", "second"], Date.now() + 60_000);
    await stopping;
    await pause(300);
    const [, second] = started();
    const survived = second !== undefined && alive(second);
    if (survived) process.kill(-second, "SIGKILL");
    assert.equal(survived, false, "the gh started during stopAll survived it");
  },
);
