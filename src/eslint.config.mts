import { fileURLToPath } from "node:url";
import { defineConfig } from "eslint/config";
import { createNodeResolver, importX } from "eslint-plugin-import-x";
import tseslint from "typescript-eslint";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const plugins = ["guard", "hud", "mesh", "sounds", "dev-tools"] as const;
const at = (path: string): string => `src/plugins/${path}`;
const forgeWatch = "dev-tools/skills/land/scripts/forge-watch";
const landMany = "dev-tools/skills/land/scripts/land-many";

// Architecture rules (docs/wip/separation-of-concerns.md). Direction only goes down:
// hooks (entries) -> adapters -> runtime/handlers -> runtime/services -> core (pure).
// Existing violations live in eslint-suppressions.json and may only shrink.
const zone = (
  target: string | string[],
  from: string | string[],
  message: string,
) => ({
  target,
  from,
  message,
});

const pluginZones = plugins.map((p) =>
  zone(
    at(p),
    plugins.filter((q) => q !== p).map(at),
    `A plugin installs alone: ${p} cannot import another plugin. Duplicate the few lines you need here (docs/wip/separation-of-concerns.md, 3.6).`,
  ),
);

const layerZones = [
  zone(
    at("guard/core"),
    [at("guard/runtime"), at("guard/adapters"), at("guard/hooks")],
    "core is pure and imports nothing above it. Pass what you need in as an argument and let runtime/ gather it.",
  ),
  zone(
    at("guard/runtime/services"),
    [at("guard/runtime/handlers"), at("guard/adapters"), at("guard/hooks")],
    "services sit below handlers, adapters and entries. Move the shared piece down into services/ or core/.",
  ),
  zone(
    at("guard/runtime/handlers"),
    [at("guard/adapters"), at("guard/hooks")],
    "handlers are harness-neutral: wire formats belong in adapters/, and nothing imports an entry file.",
  ),
  zone(
    at("guard/adapters"),
    at("guard/hooks"),
    "adapters never import an entry file (hooks/). Put the shared code in runtime/ or adapters/.",
  ),
  zone(
    [
      at("guard/runtime"),
      at("guard/adapters"),
      at("guard/hooks"),
      "src/scripts",
      "src/tests",
    ],
    ["shell", "command", "features", "evaluate"].map((d) =>
      at(`guard/core/${d}`),
    ),
    "core's internals are private: import core/engine.mjs (or rules, registration, result, constants, types).",
  ),
  zone(
    at("mesh/runtime"),
    [at("mesh/adapters"), at("mesh/hooks"), at("mesh/skills")],
    "runtime is harness-neutral: wire formats belong in adapters/, and nothing imports an entry file.",
  ),
  zone(
    at("mesh/adapters"),
    [at("mesh/hooks"), at("mesh/skills")],
    "adapters never import an entry file (hooks/, skills/*/scripts/). Put the shared code in runtime/ or adapters/.",
  ),
  ...["hud", "mesh", "sounds"].flatMap((p) => [
    zone(
      at(`${p}/core`),
      [at(`${p}/adapters`), at(`${p}/hooks`)],
      "core is pure and imports nothing above it. Pass what you need in as an argument.",
    ),
    zone(
      at(`${p}/adapters`),
      at(`${p}/hooks`),
      "adapters never import an entry file (hooks/). Put the shared code in core/ or adapters/.",
    ),
  ]),
  zone(
    at(`${forgeWatch}/core`),
    [
      at(`${forgeWatch}/runtime`),
      at(`${forgeWatch}/adapters`),
      at(`${forgeWatch}.mts`),
    ],
    "core is pure and imports nothing above it. Pass what you need in as an argument.",
  ),
  zone(
    at(`${forgeWatch}/runtime`),
    [at(`${forgeWatch}/adapters`), at(`${forgeWatch}.mts`)],
    "runtime is host-neutral: gh, the clock and the log files come in through its ports, and nothing imports the entry file.",
  ),
  zone(
    at(`${forgeWatch}/adapters`),
    at(`${forgeWatch}.mts`),
    "adapters never import the entry file. Put the shared code in runtime/ or adapters/.",
  ),
  zone(
    at(`${landMany}/core`),
    [
      at(`${landMany}/runtime`),
      at(`${forgeWatch}/runtime`),
      at(`${forgeWatch}/adapters`),
      at(`${landMany}.mts`),
    ],
    "core is pure and imports nothing above it (it may use forge-watch's core). Pass what you need in as an argument.",
  ),
  zone(
    at(`${landMany}/runtime`),
    [at(`${forgeWatch}/adapters`), at(`${landMany}.mts`)],
    "runtime is host-neutral: gh and the clock come in through forge-watch's ports, and nothing imports the entry file.",
  ),
  zone(
    at(forgeWatch),
    [at(landMany), at(`${landMany}.mts`)],
    "forge-watch is the engine land-many builds on: it never imports land-many.",
  ),
  zone(
    ["src/scripts", "src/tests"],
    ["guard", "hud", "mesh", "sounds"].map((p) => at(`${p}/hooks`)),
    "Tooling imports a plugin's public core files, never an entry file (hooks/). Move the constant you need into core/.",
  ),
];

const IMPURE = [
  "fs",
  "fs/promises",
  "child_process",
  "os",
  "net",
  "http",
  "https",
  "dns",
  "worker_threads",
].flatMap((m) => [m, `node:${m}`]);

export default defineConfig(
  {
    ignores: ["**/*.mjs", "node_modules/**", "plugins/**/tests/**"],
  },
  {
    files: ["**/*.mts"],
    extends: [
      tseslint.configs.strictTypeChecked,
      tseslint.configs.stylisticTypeChecked,
    ],
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: repoRoot,
      },
    },
  },
  {
    files: ["**/*.mts"],
    plugins: { "import-x": importX },
    settings: {
      "import-x/resolver-next": [
        createNodeResolver({
          extensions: [".mts", ".mjs"],
          extensionAlias: { ".mjs": [".mts", ".mjs"] },
        }),
      ],
    },
    linterOptions: { reportUnusedDisableDirectives: "error" },
    rules: {
      "import-x/no-restricted-paths": [
        "error",
        { basePath: repoRoot, zones: [...pluginZones, ...layerZones] },
      ],
    },
  },
  {
    files: ["plugins/**/*.mts"],
    rules: {
      "max-lines": [
        "error",
        { max: 500, skipBlankLines: true, skipComments: true },
      ],
    },
  },
  {
    files: ["plugins/**/*.test.mts"],
    rules: {
      "max-lines": [
        "error",
        { max: 1200, skipBlankLines: true, skipComments: true },
      ],
    },
  },
  {
    // core is pure: facts come in through arguments or injected runners.
    files: [
      "plugins/*/core/**/*.mts",
      "plugins/dev-tools/skills/*/scripts/**/core/**/*.mts",
    ],
    ignores: ["**/*.test.mts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: IMPURE.map((name) => ({
            name,
            message:
              "core is pure: no fs, process, os or network. Take the data as an argument, or an injected runner, and do the I/O in runtime/ (or adapters/).",
          })),
        },
      ],
      "no-restricted-globals": [
        "error",
        {
          name: "process",
          message: "core is pure: pass the environment in as an argument.",
        },
        {
          name: "fetch",
          message:
            "core is pure: take a fetch function as an argument (see runtime/services/otel).",
        },
      ],
    },
  },
  {
    // Only entry files read argv or exit the process.
    files: ["plugins/**/*.mts"],
    ignores: [
      "**/*.test.mts",
      "plugins/*/hooks/**",
      "plugins/mesh/skills/*/scripts/mesh.mts",
      "plugins/dev-tools/pi/subagent.mts",
      "plugins/guard/runtime/services/checker-run.mts",
      "plugins/dev-tools/skills/land/scripts/forge-watch.mts",
      "plugins/dev-tools/skills/land/scripts/land-many.mts",
      "plugins/dev-tools/skills/host-hygiene/scripts/repo-sweep.mts",
      "plugins/dev-tools/skills/host-hygiene/scripts/memory-lint.mts",
    ],
    rules: {
      "no-restricted-syntax": [
        "error",
        {
          selector:
            "MemberExpression[object.name='process'][property.name=/^(argv|exit)$/]",
          message:
            "Only an entry file reads argv or exits. Take the value as an argument; the entry (hooks/) passes it in.",
        },
      ],
    },
  },
);
