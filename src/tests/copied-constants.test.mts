import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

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
