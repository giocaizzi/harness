import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { sessionStore } from "../runtime/services/session-store.mjs";


void test("parallel hook processes keep every loaded skill", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "guard-test-"));
  const script = fileURLToPath(new URL("./guard.mjs", import.meta.url));
  const names = Array.from({ length: 20 }, (_, i) => `skill-${String(i)}`);
  await Promise.all(
    names.map(
      (n) =>
        new Promise<void>((res) => {
          const child = spawn(process.execPath, [script], {
            env: {
              ...process.env,
              CLAUDE_PLUGIN_DATA: dataDir,
              GUARD_OTEL: "off",
            },
            stdio: ["pipe", "ignore", "ignore"],
          });
          child.on("exit", () => {
            res();
          });
          child.stdin.end(
            JSON.stringify({
              session_id: "q",
              cwd: dataDir,
              hook_event_name: "PreToolUse",
              tool_name: "Skill",
              tool_input: { skill: n },
            }),
          );
        }),
    ),
  );
  assert.deepEqual(
    sessionStore(dataDir, "q").load().loaded.sort(),
    [...names].sort(),
  );
});
