import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { isMain as devToolsIsMain } from "../plugins/dev-tools/skills/host-hygiene/scripts/is-main.mjs";
import { isMain as meshIsMain } from "../plugins/mesh/runtime/is-main.mjs";
import { isMain as soundsIsMain } from "../plugins/sounds/adapters/is-main.mjs";
import { isMain as scriptsIsMain } from "../scripts/is-main.mjs";

// Plugins install alone, so a constant two plugins need is copied. This keeps the copies equal.
const SRC = fileURLToPath(new URL("../src/plugins/", import.meta.url));

const walk = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory()
      ? walk(join(dir, e.name))
      : e.name.endsWith(".mts") && !e.name.endsWith(".test.mts")
        ? [join(dir, e.name)]
        : [],
  );

const literal = (dir: string, name: string): string => {
  const found = walk(join(SRC, dir)).flatMap((file) => {
    const m = new RegExp(`const ${name} = (/.+/[a-z]*);`).exec(
      readFileSync(file, "utf8"),
    );
    return m?.[1] ? [m[1]] : [];
  });
  assert.equal(found.length, 1, `${name} must be defined once under ${dir}`);
  return found[0] ?? "";
};

void test("repo-sweep's SECRET_SEGMENT is guard's NEVER_REGEN", () => {
  assert.equal(
    literal("dev-tools/skills/host-hygiene/scripts", "SECRET_SEGMENT"),
    literal("guard/core", "NEVER_REGEN"),
  );
});

const IS_MAIN_COPIES = [
  "src/plugins/mesh/runtime/is-main.mts",
  "src/plugins/sounds/adapters/is-main.mts",
  "src/plugins/dev-tools/skills/host-hygiene/scripts/is-main.mts",
  "src/scripts/is-main.mts",
];

void test("every copy of the entry check is the same text", () => {
  const root = fileURLToPath(new URL("../", import.meta.url));
  const [first, ...rest] = IS_MAIN_COPIES.map((p) =>
    readFileSync(join(root, p), "utf8"),
  );
  for (const [i, text] of rest.entries()) {
    assert.equal(text, first, `${IS_MAIN_COPIES[i + 1] ?? ""} differs`);
  }
});

void test("the entry check runs a script called through a symlinked path", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "is-main-"));
  t.after(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  const real = join(dir, "entry.mjs");
  writeFileSync(real, "");
  const link = join(dir, "link.mjs");
  try {
    symlinkSync(real, link);
  } catch {
    t.skip(
      "this account cannot create a symlink (Windows without developer mode)",
    );
    return;
  }
  const url = pathToFileURL(real).href;
  for (const isMain of [
    meshIsMain,
    soundsIsMain,
    devToolsIsMain,
    scriptsIsMain,
  ]) {
    assert.equal(isMain(url, link), true, "through the link");
    assert.equal(isMain(url, real), true, "by its own path");
    assert.equal(isMain(url, join(dir, "other.mjs")), false, "another file");
    assert.equal(isMain(url, undefined), false, "no argv[1]");
  }
});

void test("an entry called through a symlink runs its main (sounds' Codex hook)", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "is-main-"));
  t.after(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  const link = join(dir, "codex.mjs");
  try {
    symlinkSync(
      fileURLToPath(
        new URL("../plugins/sounds/hooks/codex.mjs", import.meta.url),
      ),
      link,
    );
  } catch {
    t.skip(
      "this account cannot create a symlink (Windows without developer mode)",
    );
    return;
  }
  const run = spawnSync(process.execPath, [link], {
    input: "{}",
    encoding: "utf8",
  });
  assert.equal(run.status, 0);
  assert.equal(run.stdout, "{}");
});
