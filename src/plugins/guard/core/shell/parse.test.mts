import assert from "node:assert/strict";
import { test } from "node:test";
import { forEachChild } from "../vendor/unbash/parser.mjs";
import { parseShell, type Parsed } from "./parse.mjs";

function defined<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) {
    throw new Error("Missing expected value");
  }
  return value;
}

interface Found {
  name: string;
  pos: number;
  offset: number;
}

function commands(parsed: Parsed): Found[] {
  const found: Found[] = [];
  for (const { offset, end, script } of parsed.fragments) {
    const walk = (node: unknown): void => {
      const n = node as { type: string; pos: number; name?: { text: string } };
      if (
        n.type === "Command" &&
        n.name !== undefined &&
        offset + n.pos < end
      ) {
        found.push({ name: n.name.text, pos: n.pos, offset });
      }
      forEachChild(node as Parameters<typeof forEachChild>[0], walk);
    };
    walk(script);
  }
  return found;
}

function names(src: string): string[] {
  const parsed = parseShell(src);
  assert.notEqual(parsed, null);
  return commands(defined(parsed)).map((c) => c.name);
}

void test("a plain command is one fragment, nothing skipped", () => {
  const parsed = parseShell("gh pr view 5");
  assert.equal(defined(parsed).fragments.length, 1);
  assert.deepEqual(defined(parsed).skipped, []);
});

void test("PowerShell do/until: skips `do`, still sees later commands", () => {
  const src = "do { gh pr view 5; Start-Sleep 5 } until ($done)";
  const parsed = parseShell(src);
  assert.equal(parsed?.skipped[0]?.text, "do");
  const found = names(src);
  assert.ok(found.includes("gh"));
  assert.ok(found.includes("Start-Sleep"));
});

void test("PowerShell foreach: recovers the gh command", () => {
  assert.ok(
    names("foreach ($i in 1..10) { gh run view 1; Start-Sleep 5 }").includes(
      "gh",
    ),
  );
});

void test("no duplicate command across fragments", () => {
  const found = names("if ($x) { Remove-Item -Force C:\\x }");
  assert.equal(found.filter((n) => n === "Remove-Item").length, 1);
});

void test("deep nesting does not throw (unbash caps nesting itself)", () => {
  const parsed = parseShell('"$('.repeat(20000));
  assert.ok(parsed === null || parsed.fragments.length >= 1);
});

void test("resync limit is unreadable and fast", () => {
  const start = performance.now();
  assert.equal(parseShell(") ".repeat(5000)), null);
  assert.ok(performance.now() - start < 1000);
});

void test("pos + offset indexes the command in the original string", () => {
  const src = "echo a; do { rm x }";
  const parsed = defined(parseShell(src));
  const rm = commands(parsed).find((c) => c.name === "rm");
  assert.ok(rm);
  assert.equal(src.slice(rm.pos + rm.offset, rm.pos + rm.offset + 2), "rm");
});

void test("memo returns the same object for the same string", () => {
  assert.equal(parseShell("echo memo"), parseShell("echo memo"));
});

void test("zsh =(cmd) is read as a substitution; bash arrays and quoted text are not touched", () => {
  const substs = (src: string): string[] => {
    const found: string[] = [];
    const walk = (node: unknown): void => {
      const n = node as { type: string; text: string };
      if (n.type === "CommandExpansion") found.push(n.text);
      forEachChild(node as Parameters<typeof forEachChild>[0], walk);
    };
    walk(defined(parseShell(src)).fragments[0]?.script);
    return found;
  };
  assert.deepEqual(substs("cat =(rm -rf src)"), ["$(rm -rf src)"]);
  assert.deepEqual(substs("diff =(ls) =(ls -a)"), ["$(ls)", "$(ls -a)"]);
  assert.deepEqual(substs("x=(a b)"), []);
  assert.deepEqual(substs('echo "a=(b)"'), []);
  assert.deepEqual(substs("echo a==(b)"), []);
  assert.equal(defined(parseShell("cat =(rm x)")).skipped.length, 0);
});

void test("a short script with many foreign lines resumes past RESYNC_LIMIT within the parse budget", () => {
  const ps = Array.from(
    { length: 40 },
    (_, i) => `if ($x -eq ${String(i)}) { Write-Host a } else { Write-Host b }`,
  ).join("\n");
  assert.ok(defined(parseShell(ps)).fragments.length > 32);
});
