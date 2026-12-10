import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const wtSkill = fileURLToPath(
  new URL("../plugins/dev-tools/skills/wt/SKILL.md", import.meta.url),
);
const standupSkill = fileURLToPath(
  new URL("../plugins/dev-tools/skills/standup/SKILL.md", import.meta.url),
);
const windows = process.platform === "win32";
const pwshAvailable =
  windows &&
  spawnSync("pwsh", ["-NoProfile", "-Command", "exit 0"]).status === 0;

void test("gh @me instructions quote the PowerShell splat-sensitive argument", () => {
  for (const { file, command } of [
    {
      file: wtSkill,
      command:
        'gh pr list --author "@me" --state open --json number,headRefName,files',
    },
    {
      file: standupSkill,
      command:
        'gh pr list --author "@me" --state all --limit 20 --json number,title,state,mergeCommit,headRefName',
    },
  ]) {
    const instructions = readFileSync(file, "utf8");
    assert.ok(instructions.includes(command), `${file} misses ${command}`);
    assert.doesNotMatch(instructions, /--author\s+@me(?:\s|`|$)/);
  }
});

void test(
  "PowerShell passes quoted @me as one native argument without calling GitHub",
  { skip: !pwshAvailable && "Windows with pwsh only" },
  () => {
    const root = mkdtempSync(join(tmpdir(), "gh-author-me-"));
    try {
      const capture = join(root, "capture.mjs");
      writeFileSync(
        capture,
        "process.stdout.write(JSON.stringify(process.argv.slice(2)));\n",
      );
      writeFileSync(
        join(root, "gh.cmd"),
        `@echo off\r\n"${process.execPath}" "${capture}" %*\r\n`,
      );
      const pathPrefix = root.replaceAll("'", "''");
      const run = (authorArgument: string) =>
        spawnSync(
          "pwsh",
          [
            "-NoProfile",
            "-Command",
            `$env:PATH = '${pathPrefix}' + [IO.Path]::PathSeparator + $env:PATH; gh pr list --author ${authorArgument} --state open`,
          ],
          { encoding: "utf8", timeout: 5000 },
        );

      const oldInstruction = run("@me");
      assert.equal(oldInstruction.status, 0, oldInstruction.stderr);
      assert.notDeepEqual(JSON.parse(oldInstruction.stdout), [
        "pr",
        "list",
        "--author",
        "@me",
        "--state",
        "open",
      ]);

      const fixedInstruction = run('"@me"');
      assert.equal(fixedInstruction.status, 0, fixedInstruction.stderr);
      assert.deepEqual(JSON.parse(fixedInstruction.stdout), [
        "pr",
        "list",
        "--author",
        "@me",
        "--state",
        "open",
      ]);
    } finally {
      rmSync(root, { force: true, recursive: true });
    }
  },
);
