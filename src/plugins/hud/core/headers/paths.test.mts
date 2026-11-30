import assert from "node:assert/strict";
import { test } from "node:test";
import { fit, plain } from "../look/text.mjs";
import { pathTitle } from "./paths.mjs";

const repo = {
  cwd: "/home/me/src/app",
  home: "/home/me",
  pathStyle: "repo",
} as const;

void test("repo: under the session's directory, <repo> › dir/file with the directory dim and shrinkable", () => {
  const spans = pathTitle("/home/me/src/app/src/core/card.mts", repo);
  assert.deepEqual(spans, [
    { text: "app › src/core/", dim: true, shrink: true },
    { text: "card.mts" },
  ]);
  assert.equal(
    plain(pathTitle("/home/me/src/app/README.md", repo)),
    "app › README.md",
  );
});

void test("repo: a worktree session names repo[worktree]", () => {
  const ctx = { ...repo, cwd: "/home/me/src/app/.claude/worktrees/feat-x" };
  assert.equal(
    plain(pathTitle("/home/me/src/app/.claude/worktrees/feat-x/a/b.ts", ctx)),
    "app[feat-x] › a/b.ts",
  );
});

void test("repo: outside the session's directory, ~/ under home, else absolute", () => {
  assert.equal(
    plain(pathTitle("/home/me/.claude/settings.json", repo)),
    "~/.claude/settings.json",
  );
  assert.equal(plain(pathTitle("/etc/hosts", repo)), "/etc/hosts");
  assert.equal(
    plain(pathTitle("/etc/hosts", { ...repo, home: null })),
    "/etc/hosts",
  );
});

void test("repo: Windows separators are read as slashes", () => {
  const ctx = {
    cwd: "C:\\src\\app",
    home: "C:\\Users\\me",
    pathStyle: "repo",
  } as const;
  assert.equal(
    plain(pathTitle("C:\\src\\app\\lib\\x.ts", ctx)),
    "app › lib/x.ts",
  );
});

void test("relative, or no style: the path relative to the session's directory, as before", () => {
  const before = { cwd: "/home/me/src/app", home: "/home/me" };
  assert.deepEqual(pathTitle("/home/me/src/app/src/a.ts", before), [
    { text: "src/a.ts" },
  ]);
  assert.deepEqual(
    pathTitle("/home/me/x.ts", { ...before, pathStyle: "relative" }),
    [{ text: "/home/me/x.ts" }],
  );
});

void test("fit shrinks the directory from its left and keeps the file name", () => {
  const line = [
    { text: "Edit: " },
    ...pathTitle("/home/me/src/app/src/plugins/hud/core/cards/card.mts", repo),
  ];
  assert.equal(plain(fit(line, 30)), "Edit: …hud/core/cards/card.mts");
  assert.equal(plain(fit(line, 200)), plain(line));
  // Too narrow even with the directory gone: cut at the end.
  assert.equal(plain(fit(line, 10)), "Edit: …ca…");
});
