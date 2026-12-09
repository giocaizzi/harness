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

void test(
  "stopAll also stops a gh started while it waits, so a signal leaves no gh behind",
  { skip: !posix },
  async () => {
    // forge-watch's signal handler calls stopAll, then exits. stopAll waits up to 1 s for each tree while the watch keeps
    // going; a gh the watch starts meanwhile must not outlive forge-watch in its own process group.
    const dir = mkdtempSync(join(tmpdir(), "forge-watch-gh-"));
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
    /** Waits until `n` gh have written their pid, or `ms` passed. */
    const until = async (n: number, ms: number): Promise<number[]> => {
      const end = Date.now() + ms;
      while (started().length < n && Date.now() < end) await pause(50);
      return started();
    };
    // macOS can take seconds to exec a freshly written script when the host is busy (make test runs in parallel).
    void gh.run(["api", "first"], Date.now() + 60_000);
    assert.equal(
      (await until(1, 30_000)).length,
      1,
      "the first gh never started",
    );
    const stopping = gh.stopAll();
    // stopAll refuses to start it, so no second pid is written; a started one gets 2 s to show up.
    void gh.run(["api", "second"], Date.now() + 60_000);
    await stopping;
    const [, second] = await until(2, 2_000);
    const survived = second !== undefined && alive(second);
    if (survived) process.kill(-second, "SIGKILL");
    assert.equal(survived, false, "the gh started during stopAll survived it");
  },
);

void test(
  "a Windows termination that hangs or fails does not hold up the timed-out call",
  { skip: process.platform !== "win32" },
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "forge-watch-gh-"));
    writeFileSync(join(dir, "gh.CMD"), "@echo off\r\n:loop\r\ngoto loop\r\n");
    const endings: readonly ("hang" | "fail")[] = ["hang", "fail"];
    for (const ending of endings) {
      const terminate = (pid: number): Promise<void> => {
        process.kill(pid, "SIGTERM");
        if (ending === "hang") return new Promise<void>(() => undefined);
        return Promise.reject(new Error("simulated taskkill failure"));
      };
      const gh = createGh({ PATH: dir, PATHEXT: ".CMD" }, "win32", terminate);
      assert.ok(gh);
      assert.deepEqual(await gh.run(["api"], Date.now() + 50), {
        kind: "hung",
      });
    }
  },
);
