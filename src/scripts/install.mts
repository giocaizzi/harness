#!/usr/bin/env node
// Install what a harness cannot take from the marketplace, from this checkout, on every OS (plain copies, no
// symlinks). Re-run after `git pull`; files a previous run installed and this one no longer ships are removed.
//   node scripts/install.mjs codex        agents (.generated/codex/*.toml) -> $CODEX_HOME/agents (default ~/.codex), guard prompt rules -> rules/
//   node scripts/install.mjs opencode     skills, agents, the guard and mesh server plugins and the hud and sounds TUI plugins
//                                         -> $XDG_CONFIG_HOME/opencode (default ~/.config); opencode 2 only
//   node scripts/install.mjs antigravity  skills, agents (.generated/antigravity/*.md) -> $GEMINI_CONFIG_DIR (default ~/.gemini/config), guard and mesh hooks -> hooks.json
// Claude Code, Copilot CLI and VS Code install from the marketplace, Codex its plugins too, pi with
// `pi install git:github.com/giocaizzi/harness`: see docs/install.md.
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isMain } from "./is-main.mjs";
import { codexRules } from "../plugins/guard/core/engine.mjs";
import { rules } from "../plugins/guard/core/rules.mjs";
import { antigravityHooks } from "../plugins/guard/runtime/services/describe.mjs";
import { antigravityHooks as meshAntigravityHooks } from "../plugins/mesh/core/antigravity.mjs";
import { CODEX_RULES } from "../plugins/guard/core/constants.mjs";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PLUGINS = join(REPO, "plugins");
const plugins = (): string[] =>
  readdirSync(PLUGINS, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => join(PLUGINS, d.name));
const ls = (dir: string) =>
  existsSync(dir) ? readdirSync(dir, { withFileTypes: true }) : [];

export type PlanItem = [src: string | null, rel: string, content?: string];

// [source, target-relative path] pairs, or [null, path, content] for a generated file.
export function plan(harness: string): PlanItem[] {
  if (harness === "codex")
    return [
      ...plugins().flatMap((p) =>
        ls(join(p, ".generated", "codex"))
          .filter((f) => f.name.endsWith(".toml"))
          .map((f): PlanItem => [
            join(p, ".generated", "codex", f.name),
            join("agents", f.name),
          ]),
      ),
      // The guard's prompt rules: Codex asks for these risky commands itself (hooks cannot ask).
      [null, join("rules", CODEX_RULES), codexRules(rules)],
    ];
  if (harness === "opencode") {
    // opencode 2 loads a plugin file's default export (`{ id, setup }`), which `export *` does not forward. A server
    // plugin is a file in plugins/; a TUI plugin is a plugins/ directory holding tui.js (an .mjs root is not loaded).
    const stub = (file: string): string =>
      `// Installed by giocaizzi/harness scripts/install.mjs; re-run it after a pull.\nexport { default } from ${JSON.stringify(pathToFileURL(file).href)}\n`;
    return [
      ...plugins().flatMap((p) =>
        ls(join(p, "skills"))
          .filter((d) => d.isDirectory())
          .map((d): PlanItem => [
            join(p, "skills", d.name),
            join("skills", d.name),
          ]),
      ),
      ...plugins().flatMap((p) =>
        ls(join(p, ".generated", "opencode"))
          .filter((f) => f.name.endsWith(".md"))
          .map((f): PlanItem => [
            join(p, ".generated", "opencode", f.name),
            join("agents", f.name),
          ]),
      ),
      ...["guard", "mesh"].map((plugin): PlanItem => [
        null,
        join("plugins", `giocaizzi-${plugin}.js`),
        stub(join(PLUGINS, plugin, "hooks", "opencode.mjs")),
      ]),
      ...[
        ["hud", "opencode-tui.mjs"],
        ["sounds", "opencode.mjs"],
      ].map(([plugin = "", entry = ""]): PlanItem => [
        null,
        join("plugins", `giocaizzi-${plugin}`, "tui.js"),
        stub(join(PLUGINS, plugin, "hooks", entry)),
      ]),
    ];
  }
  if (harness === "antigravity") {
    const agyHooks =
      JSON.stringify(
        {
          "giocaizzi-guard": antigravityHooks(join(PLUGINS, "guard")),
          "giocaizzi-mesh": meshAntigravityHooks(join(PLUGINS, "mesh")),
        },
        null,
        2,
      ) + "\n";

    return [
      ...plugins().flatMap((p) =>
        ls(join(p, "skills"))
          .filter((d) => d.isDirectory())
          .map((d): PlanItem => [
            join(p, "skills", d.name),
            join("skills", d.name),
          ]),
      ),
      ...plugins().flatMap((p) =>
        ls(join(p, ".generated", "antigravity"))
          .filter((f) => f.name.endsWith(".md"))
          .flatMap((f): PlanItem[] => {
            const name = f.name.slice(0, -3);
            return [
              [
                join(p, ".generated", "antigravity", f.name),
                join("agents", name, "agent.md"),
              ],
              [
                join(p, ".generated", "antigravity", f.name),
                join("agents", f.name),
              ],
            ];
          }),
      ),
      [null, "hooks.json", agyHooks],
    ];
  }
  throw new Error(`unknown harness ${harness}: codex, opencode or antigravity`);
}

// Before opencode 2, install.mjs listed hud's TUI plugin in tui.json (`plugin`); opencode 2 finds it in plugins/ instead
// and, on its first start without a cli.json, migrates tui.json into cli.json (`plugins`: a string, or an object with a
// `package`). The old entry is taken out of both, the rest of each file left alone; a file that is not plain JSON
// (comments) is not touched, and neither file is ever created (a cli.json would stop opencode's one-time migration).
const OLD_HUD_ENTRY = "/plugins/hud/hooks/opencode-tui.mjs";

function dropHudEntry(file: string, key: "plugin" | "plugins"): void {
  let config: unknown;
  try {
    config = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return;
  }
  if (typeof config !== "object" || config === null || Array.isArray(config))
    return;
  const entries: unknown = (config as Record<string, unknown>)[key];
  if (!Array.isArray(entries)) return;
  const kept = entries.filter((entry: unknown) => {
    const spec =
      typeof entry === "object" && entry !== null && !Array.isArray(entry)
        ? (entry as { package?: unknown }).package
        : Array.isArray(entry)
          ? (entry as unknown[])[0]
          : entry;
    return !(typeof spec === "string" && spec.endsWith(OLD_HUD_ENTRY));
  });
  if (kept.length === entries.length) return;
  writeFileSync(
    file,
    JSON.stringify({ ...config, [key]: kept }, null, 2) + "\n",
  );
}

export function dropOldTuiPlugin(dir: string): void {
  dropHudEntry(join(dir, "tui.json"), "plugin");
  dropHudEntry(join(dir, "cli.json"), "plugins");
}

const isInside = (root: string, path: string): boolean => {
  const rel = relative(root, path);
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
};

export function targetDir(
  harness: string,
  env: NodeJS.ProcessEnv = process.env,
): string {
  if (harness === "codex") return env.CODEX_HOME ?? join(homedir(), ".codex");
  if (harness === "antigravity")
    return env.GEMINI_CONFIG_DIR ?? join(homedir(), ".gemini", "config");
  return join(env.XDG_CONFIG_HOME ?? join(homedir(), ".config"), "opencode");
}

export function install(
  harness: string,
  dir: string = targetDir(harness),
): string[] {
  const record = join(dir, ".giocaizzi-harness.json");
  let before: string[] = [];
  try {
    before = JSON.parse(readFileSync(record, "utf8")) as string[];
  } catch {
    // first install
  }
  const items = plan(harness);
  const now = items.map(([, rel]) => rel);
  for (const rel of before) {
    if (!now.includes(rel) && !rel.split(/[\\/]/).includes("..")) {
      rmSync(join(dir, rel), { recursive: true, force: true });
      // Remove the parent directories the prune left empty, up to (not including) dir.
      for (
        let parent = dirname(join(dir, rel));
        isInside(dir, parent);
        parent = dirname(parent)
      ) {
        try {
          rmdirSync(parent);
        } catch {
          break; // not empty, or not there: stop
        }
      }
    }
  }
  for (const [src, rel, content] of items) {
    const dest = join(dir, rel);
    mkdirSync(dirname(dest), { recursive: true });
    rmSync(dest, { recursive: true, force: true });
    if (src) {
      cpSync(src, dest, { recursive: true });
    } else if (content !== undefined) {
      writeFileSync(dest, content);
    }
  }
  writeFileSync(record, JSON.stringify(now, null, 2) + "\n");
  if (harness === "opencode") dropOldTuiPlugin(dir);
  return now.map((rel) => relative(process.cwd(), join(dir, rel)));
}

if (isMain(import.meta.url, process.argv[1])) {
  const harnesses = process.argv.slice(2);
  if (!harnesses.length) {
    console.error(
      "usage: node scripts/install.mjs codex|opencode|antigravity [...]",
    );
    process.exit(2);
  }
  for (const h of harnesses)
    console.log(
      `${h}: ${String(install(h).length)} item(s) in ${targetDir(h)}`,
    );
}
