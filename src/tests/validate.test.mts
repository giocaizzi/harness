import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  evalCaseErrors,
  ompPackageErrors,
  resolvedPathErrors,
  skillDescriptionError,
  skillLicenseError,
} from "../scripts/validate.mjs";

const writeCase = (
  root: string,
  plugin: string,
  name: string,
  text: string,
) => {
  const dir = join(root, plugin, "evals", name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "case.yaml"), text);
};

void test("evalCaseErrors: valid case.yaml files pass", () => {
  const root = mkdtempSync(join(tmpdir(), "validate-evals-"));
  writeCase(
    root,
    "infra",
    "docker-trigger",
    "name: docker-trigger\ntags: [trigger]\n",
  );
  mkdirSync(join(root, "go"), { recursive: true });
  assert.deepEqual(evalCaseErrors(root), []);
});

void test("evalCaseErrors: invalid YAML and duplicate keys fail, naming the file", () => {
  const root = mkdtempSync(join(tmpdir(), "validate-evals-"));
  writeCase(root, "infra", "ok", "name: ok\n");
  writeCase(root, "infra", "broken", "execution:\n  prompt: [unclosed\n");
  writeCase(root, "python", "dupe", "name: a\nname: b\n");
  const errors = evalCaseErrors(root);
  assert.equal(errors.length, 2);
  assert.match(
    errors[0] ?? "",
    /^plugins\/infra\/evals\/broken\/case\.yaml: invalid YAML/,
  );
  assert.match(
    errors[1] ?? "",
    /^plugins\/python\/evals\/dupe\/case\.yaml: invalid YAML/,
  );
});

void test("skillDescriptionError: 400 characters pass, 401 fail naming the skill and the limit", () => {
  const front = (n: number) => `name: x\ndescription: ${"a".repeat(n)}\n`;
  assert.equal(skillDescriptionError("x", front(400)), null);
  const error = skillDescriptionError("x", front(401));
  assert.match(
    error ?? "",
    /^skills\/x: description is 401 characters, over the 400 limit/,
  );
});

void test("skillDescriptionError: missing frontmatter, no description or invalid YAML are not this check's", () => {
  assert.equal(skillDescriptionError("x", undefined), null);
  assert.equal(skillDescriptionError("x", "name: x\n"), null);
  assert.equal(skillDescriptionError("x", "description: [unclosed\n"), null);
});

void test("skillLicenseError: a license line passes, its absence names the skill", () => {
  assert.equal(skillLicenseError("x", "name: x\nlicense: MIT\n"), null);
  assert.equal(skillLicenseError("x", undefined), null);
  assert.match(
    skillLicenseError("x", "name: x\ndescription: d\n") ?? "",
    /^skills\/x: frontmatter needs a license field/,
  );
});

const writeOmp = (
  root: string,
  plugin: string,
  pkg: unknown,
  file?: string,
) => {
  mkdirSync(join(root, plugin, "hooks"), { recursive: true });
  writeFileSync(join(root, plugin, "package.json"), JSON.stringify(pkg));
  if (file) writeFileSync(join(root, plugin, file), "");
};

void test("ompPackageErrors: a private package naming an existing in-plugin extension passes", () => {
  const root = mkdtempSync(join(tmpdir(), "validate-omp-"));
  writeOmp(
    root,
    "guard",
    {
      name: "@giocaizzi-harness/guard",
      private: true,
      omp: { extensions: ["./hooks/omp.mjs"] },
    },
    "hooks/omp.mjs",
  );
  assert.deepEqual(ompPackageErrors(root, ["guard"]), []);
});

void test("ompPackageErrors: missing manifest, wrong name, absent or escaping extension fail naming the plugin", () => {
  const root = mkdtempSync(join(tmpdir(), "validate-omp-"));
  writeOmp(root, "hud", {
    name: "hud",
    omp: { extensions: ["./hooks/missing.mjs", "../guard/hooks/omp.mjs"] },
  });
  const errors = ompPackageErrors(root, ["guard", "hud"]);
  assert.match(errors[0] ?? "", /^plugins\/guard\/package\.json: missing/);
  assert.ok(
    errors.some((e) => e.includes("plugins/hud/package.json: name must be")),
  );
  assert.ok(errors.some((e) => e.includes('must be "private": true')));
  assert.ok(!errors.some((e) => e.includes('"version"')));
  assert.ok(errors.some((e) => e.includes("missing.mjs does not exist")));
  assert.ok(errors.some((e) => e.includes("leaves the plugin directory")));
});

void test("ompPackageErrors: a version fails, since OMP reads the marketplace entry's and it would drift", () => {
  const root = mkdtempSync(join(tmpdir(), "validate-omp-"));
  writeOmp(
    root,
    "guard",
    {
      name: "@giocaizzi-harness/guard",
      private: true,
      version: "2.1.0",
      omp: { extensions: ["./hooks/omp.mjs"] },
    },
    "hooks/omp.mjs",
  );
  assert.deepEqual(ompPackageErrors(root, ["guard"]), [
    'plugins/guard/package.json: must not carry a "version" (OMP reads the marketplace entry\'s)',
  ]);
});

const writeText = (root: string, rel: string, text: string) => {
  const file = join(root, rel);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
};

void test("resolvedPathErrors: fails on each resolved-path form with file:line", () => {
  const root = mkdtempSync(join(tmpdir(), "validate-paths-"));
  writeText(
    root,
    "plugins/dev-tools/skills/x/SKILL.md",
    "ok\nrun ~/.omp/plugins/cache/plugins/giocaizzi-harness___dev-tools___2.7.0/skills/x/a.sh\n",
  );
  writeText(
    root,
    "plugins/dev-tools/agents/a.md",
    "/home/u/plugins/cache/giocaizzi-harness/dev-tools/2.7.0/skills/x\n",
  );
  writeText(root, "docs/guide.md", "see ~/.claude/plugins/cache/foo/bar\n");
  writeText(root, "README.md", "~/.copilot/installed-plugins/g/dev-tools/\n");
  writeText(root, "AGENTS.md", "plugins/cache/x/1.2.3/y\n");
  const errors = resolvedPathErrors(root);
  assert.ok(
    errors.some((e) =>
      e.startsWith("plugins/dev-tools/skills/x/SKILL.md:2: OMP cache"),
    ),
  );
  assert.ok(
    errors.some((e) => e.startsWith("plugins/dev-tools/agents/a.md:1:")),
  );
  assert.ok(errors.some((e) => e.startsWith("docs/guide.md:1: Claude plugin")));
  assert.ok(errors.some((e) => e.startsWith("README.md:1: installed-plugins")));
  assert.ok(errors.some((e) => e.startsWith("AGENTS.md:1:")));
});

void test("resolvedPathErrors: unversioned Codex and OMP caches, hook entries and plugin READMEs", () => {
  const root = mkdtempSync(join(tmpdir(), "validate-paths-"));
  writeText(
    root,
    "docs/a.md",
    "$CODEX_HOME/plugins/cache/g/dev-tools/skills\n",
  );
  writeText(root, "docs/b.md", "~/.codex/plugins/cache/g/dev-tools/\n");
  writeText(root, "docs/c.md", "~/.omp/agent/plugins/cache/x/skills\n");
  writeText(
    root,
    "plugins/mesh/hooks/hooks.json",
    '{"c":"~/.omp/plugins/cache/m"}\n',
  );
  writeText(root, "plugins/mesh/README.md", "see ~/.claude/plugins/cache/m\n");
  writeText(
    root,
    "plugins/mesh/hooks/x.test.mjs",
    "const fixture = '~/.claude/plugins/cache/m';\n",
  );
  const errors = resolvedPathErrors(root);
  assert.ok(errors.some((e) => e.startsWith("docs/a.md:1: Codex plugin")));
  assert.ok(errors.some((e) => e.startsWith("docs/b.md:1: Codex plugin")));
  assert.ok(errors.some((e) => e.startsWith("docs/c.md:1: OMP plugin")));
  assert.ok(
    errors.some((e) => e.startsWith("plugins/mesh/hooks/hooks.json:1: OMP")),
  );
  assert.ok(errors.some((e) => e.startsWith("plugins/mesh/README.md:1:")));
  assert.ok(
    !errors.some((e) => e.startsWith("plugins/mesh/hooks/x.test.mjs")),
    "a test fixture is not committed instructions",
  );
});

void test("resolvedPathErrors: ${CLAUDE_PLUGIN_ROOT} and the allow-listed doc pass", () => {
  const root = mkdtempSync(join(tmpdir(), "validate-paths-"));
  writeText(
    root,
    "plugins/dev-tools/skills/x/SKILL.md",
    "${CLAUDE_PLUGIN_ROOT}/skills/x/scripts/a.sh\n",
  );
  writeText(
    root,
    "docs/compatibility.md",
    "~/.copilot/installed-plugins/g/dev-tools/\n~/.omp/plugins/cache/plugins/giocaizzi-harness___dev-tools___2.7.0/\n$CODEX_HOME/plugins/cache/g/dev-tools/2.7.0/\n",
  );
  assert.deepEqual(resolvedPathErrors(root), []);
});

void test("resolvedPathErrors: legitimate text is not flagged", () => {
  const root = mkdtempSync(join(tmpdir(), "validate-paths-"));
  writeText(
    root,
    "plugins/dev-tools/skills/host-hygiene/SKILL.md",
    [
      "Reads `plugins/installed_plugins.json` and the `<marketplace>/<plugin>/<version>` dirs under plugins/cache/.",
      "The giocaizzi-harness plugin dev-tools shipped in 2.7.0 (see CHANGELOG).",
      "Run `node ${CLAUDE_PLUGIN_ROOT}/hooks/x.mjs`; bump to v1.2.3.",
      "",
    ].join("\n"),
  );
  writeText(root, "docs/changelog.md", "## 1.2.3\n- giocaizzi-harness 2.0.0\n");
  assert.deepEqual(resolvedPathErrors(root), []);
});

void test("resolvedPathErrors: CRLF files report the right line", () => {
  const root = mkdtempSync(join(tmpdir(), "validate-paths-"));
  writeText(root, "docs/win.md", "a\r\nb\r\n~/.claude/plugins/cache/x\r\n");
  const errors = resolvedPathErrors(root);
  assert.equal(errors.length, 1);
  assert.ok(errors[0]?.startsWith("docs/win.md:3: "));
});
