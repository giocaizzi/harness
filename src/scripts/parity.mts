#!/usr/bin/env node
// Parity check: every skill and agent this repo authors must reach every supported harness through the repo's own
// packaging, not just exist on disk. Each harness's delivery is read from what it actually consumes: the marketplace
// and per-harness plugin manifests (Claude Code, Copilot CLI, Codex, OMP), scripts/install.mjs's plan (Codex agents,
// opencode) and package.json's `pi` key plus the subagent tool's loader (pi). VS Code reads the Claude format, so the
// Claude delivery covers it (validate.mjs checks its format rules). Parity here means delivery: every skill and agent
// reaches every harness. Feature parity of hooks and UI is stated per cell in docs/compatibility.md with the gap
// vocabulary ("What counts as a gap") and is not checked here. Usage: node scripts/parity.mjs
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { isMain } from "./is-main.mjs";
import { plan } from "./install.mjs";
import { loadAgents } from "../plugins/dev-tools/pi/agents.mjs";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const HARNESSES = [
  "claude",
  "copilot",
  "codex",
  "opencode",
  "pi",
  "omp",
  "antigravity",
] as const;
export type Harness = (typeof HARNESSES)[number];

export interface SkillItem {
  plugin: string;
  name: string;
}

export interface AgentItem {
  plugin: string;
  name: string;
}

export interface Inventory {
  skills: SkillItem[];
  agents: AgentItem[];
}

export interface HarnessDelivery {
  skills: Set<string>;
  agents: Set<string>;
}

export type Deliveries = Record<Harness, HarnessDelivery>;

export interface AgentTierDef {
  plugin: string;
  name: string;
  claude: { model?: string; effort?: string };
  codex: { model?: string; effort?: string };
  copilot: { model?: string };
  opencode: { model?: string };
  antigravity: { model?: string };
}

interface MarketplaceManifest {
  plugins: { name: string }[];
}

interface CopilotPluginManifest {
  agents?: string[];
}

interface PiConfig {
  pi?: {
    skills?: string[];
    extensions?: string[];
  };
}

const json = (path: string): unknown => JSON.parse(readFileSync(path, "utf8"));
const dirs = (dir: string): string[] =>
  existsSync(dir)
    ? readdirSync(dir, { withFileTypes: true })
        .filter((d) => d.isDirectory())
        .map((d) => d.name)
    : [];
const files = (dir: string, ext: string): string[] =>
  existsSync(dir)
    ? readdirSync(dir)
        .filter((f) => f.endsWith(ext))
        .map((f) => f.slice(0, -ext.length))
    : [];
const posix = (path: string): string => path.split(sep).join("/");

// What the repo authors: skills (plugins/*/skills/*/SKILL.md) and agents (plugins/*/agents/*.md), each with its plugin.
export function inventory(): Inventory {
  const plugins = dirs(join(repo, "plugins"));
  const skills = plugins.flatMap((plugin) =>
    dirs(join(repo, "plugins", plugin, "skills"))
      .filter((s) =>
        existsSync(join(repo, "plugins", plugin, "skills", s, "SKILL.md")),
      )
      .map((name) => ({ plugin, name })),
  );
  const agents = plugins.flatMap((plugin) =>
    files(join(repo, "plugins", plugin, "agents"), ".md").map((name) => ({
      plugin,
      name,
    })),
  );
  return { skills, agents };
}

// What each harness receives: harness -> { skills: Set<name>, agents: Set<name> }.
export function deliveries(): Deliveries {
  const listed = (
    json(
      join(repo, ".claude-plugin", "marketplace.json"),
    ) as MarketplaceManifest
  ).plugins
    .map((p) => p.name)
    .filter((p) => existsSync(join(repo, "plugins", p)));
  const skillsOf = (plugins: string[]): string[] =>
    plugins.flatMap((p) =>
      dirs(join(repo, "plugins", p, "skills")).filter((s) =>
        existsSync(join(repo, "plugins", p, "skills", s, "SKILL.md")),
      ),
    );
  const manifest = (p: string, path: string): unknown =>
    existsSync(join(repo, "plugins", p, path))
      ? json(join(repo, "plugins", p, path))
      : null;

  const out: Record<string, { skills: string[]; agents: string[] }> = {};

  // Claude Code: marketplace plugins, skills and agents/*.md auto-discovered.
  out.claude = {
    skills: skillsOf(listed),
    agents: listed.flatMap((p) =>
      files(join(repo, "plugins", p, "agents"), ".md"),
    ),
  };

  // OMP: reads the Claude-format marketplace and each plugin's `.claude-plugin/plugin.json`, so skills and agents/*.md
  // arrive as they do for Claude; the executable integrations (`omp.extensions`) are checked by validate.mjs.
  const ompPlugins = listed.filter(
    (p) => manifest(p, ".claude-plugin/plugin.json") !== null,
  );
  out.omp = {
    skills: skillsOf(ompPlugins),
    agents: ompPlugins.flatMap((p) =>
      files(join(repo, "plugins", p, "agents"), ".md"),
    ),
  };

  // Copilot CLI: its own manifest, which must point at .generated/copilot/ for the .agent.md files.
  const copilot = listed.filter(
    (p) => manifest(p, ".github/plugin/plugin.json") !== null,
  );
  out.copilot = {
    skills: skillsOf(copilot),
    agents: copilot
      .filter((p) =>
        (
          manifest(
            p,
            ".github/plugin/plugin.json",
          ) as CopilotPluginManifest | null
        )?.agents?.includes("./.generated/copilot/"),
      )
      .flatMap((p) =>
        files(join(repo, "plugins", p, ".generated", "copilot"), ".agent.md"),
      ),
  };

  // Codex: plugins (skills) through .codex-plugin/plugin.json; agents only as the TOML install.mjs copies.
  const codexAgents = plan("codex")
    .filter(([src, rel]) => src && posix(rel).startsWith("agents/"))
    .map(([, rel]) => basename(rel, ".toml"));
  out.codex = {
    skills: skillsOf(
      listed.filter((p) => manifest(p, ".codex-plugin/plugin.json") !== null),
    ),
    agents: codexAgents,
  };

  // opencode: everything comes from install.mjs, flattened into skills/<name> and agents/<name>.md.
  const opencode = plan("opencode")
    .filter(([src]) => src)
    .map(([, rel]) => posix(rel));
  out.opencode = {
    skills: opencode
      .filter((rel) => rel.startsWith("skills/"))
      .map((rel) => rel.slice("skills/".length)),
    agents: opencode
      .filter((rel) => rel.startsWith("agents/"))
      .map((rel) => basename(rel, ".md")),
  };

  // pi: package.json `pi.skills` globs, and the agents the subagent extension loads (only if it is loaded).
  const pi = (json(join(repo, "package.json")) as PiConfig).pi ?? {};
  const glob = (pattern: string): RegExp =>
    new RegExp(
      `^${posix(pattern)
        .replace(/^\.\//, "")
        .replace(/[.+^${}()|[\]\\]/g, "\\$&")
        .replace(/\*/g, "[^/]+")}$`,
    );
  const piSkillDirs = (pi.skills ?? []).map(glob);
  const piPlugins = dirs(join(repo, "plugins")).filter((p) =>
    piSkillDirs.some((re) => re.test(`plugins/${p}/skills`)),
  );
  const subagent = (pi.extensions ?? []).some(
    (e) =>
      posix(relative(repo, resolve(repo, e))) ===
      "plugins/dev-tools/pi/subagent.mjs",
  );
  out.pi = {
    skills: skillsOf(piPlugins),
    agents: subagent
      ? loadAgents(join(repo, "plugins")).map((a) => a.name)
      : [],
  };

  // antigravity: skills and agents from install.mjs plan
  const agyItems = plan("antigravity")
    .filter(([src]) => src)
    .map(([, rel]) => posix(rel));
  out.antigravity = {
    skills: agyItems
      .filter((rel) => rel.startsWith("skills/"))
      .map((rel) => rel.slice("skills/".length)),
    agents: agyItems
      .filter((rel) => rel.startsWith("agents/") && rel.endsWith("/agent.md"))
      .map((rel) => rel.slice("agents/".length, -"/agent.md".length)),
  };

  const result: Partial<Deliveries> = {};
  for (const h of HARNESSES) {
    const d = out[h] ?? { skills: [], agents: [] };
    result[h] = { skills: new Set(d.skills), agents: new Set(d.agents) };
  }
  return result as Deliveries;
}

// Every skill or agent a harness does not receive, and skill names that clash once opencode and pi flatten them.
export function gaps(
  { skills, agents }: Inventory,
  delivered: Partial<Deliveries>,
): string[] {
  const found: string[] = [];
  const seen = new Map<string, string>();
  for (const s of skills) {
    const prev = seen.get(s.name);
    if (prev !== undefined) {
      found.push(
        `skill ${s.name}: in both ${prev} and ${s.plugin}; opencode and pi install skills by name, so one would shadow the other`,
      );
    }
    seen.set(s.name, s.plugin);
  }
  for (const h of HARNESSES) {
    const d = delivered[h] ?? { skills: new Set(), agents: new Set() };
    for (const s of skills) {
      if (!d.skills.has(s.name))
        found.push(`skill ${s.plugin}:${s.name}: not delivered to ${h}`);
    }
    for (const a of agents) {
      if (!d.agents.has(a.name))
        found.push(`agent ${a.plugin}:${a.name}: not delivered to ${h}`);
    }
  }
  return found;
}

// The tier each harness's definition of an agent sets: Claude `model` and `effort`, Codex `model` and
// `model_reasoning_effort`, a Copilot or opencode `model`. pi has no per-agent settings (session model).
export function tiers({ agents }: Inventory): AgentTierDef[] {
  const field = (path: string, key: string): string | undefined =>
    existsSync(path)
      ? new RegExp(`^${key}\\s*[:=]\\s*"?([^"\\r\\n]*)"?\\s*$`, "m").exec(
          readFileSync(path, "utf8"),
        )?.[1]
      : undefined;
  return agents.map(({ plugin, name }) => {
    const dir = join(repo, "plugins", plugin);
    return {
      plugin,
      name,
      claude: {
        model: field(join(dir, "agents", `${name}.md`), "model"),
        effort: field(join(dir, "agents", `${name}.md`), "effort"),
      },
      codex: {
        model: field(join(dir, ".generated", "codex", `${name}.toml`), "model"),
        effort: field(
          join(dir, ".generated", "codex", `${name}.toml`),
          "model_reasoning_effort",
        ),
      },
      copilot: {
        model: field(
          join(dir, ".generated", "copilot", `${name}.agent.md`),
          "model",
        ),
      },
      opencode: {
        model: field(
          join(dir, ".generated", "opencode", `${name}.md`),
          "model",
        ),
      },
      antigravity: {
        model: field(
          join(dir, ".generated", "antigravity", `${name}.md`),
          "model",
        ),
      },
    };
  });
}

// One agent, one tier everywhere. Claude names the tier with its model; the other harnesses take the session's
// model or the user's per-agent settings, so a model pinned in their files would drift from it. Effort is per agent in Claude and Codex only, and must agree.
export function tierGaps(defs: AgentTierDef[]): string[] {
  const found: string[] = [];
  for (const d of defs) {
    const targets: ("codex" | "copilot" | "opencode" | "antigravity")[] = [
      "codex",
      "copilot",
      "opencode",
      "antigravity",
    ];
    for (const h of targets) {
      const targetModel = d[h].model;
      if (targetModel !== undefined) {
        found.push(
          `agent ${d.plugin}:${d.name}: ${h} pins model ${targetModel}; leave it to the session so the tier matches Claude's ${d.claude.model ?? "default"}`,
        );
      }
    }
    if (d.claude.effort !== d.codex.effort) {
      found.push(
        `agent ${d.plugin}:${d.name}: effort ${d.claude.effort ?? "unset"} in Claude but ${d.codex.effort ?? "unset"} in Codex`,
      );
    }
  }
  return found;
}

// Every agent authored must have skill access across all harnesses that support it:
// - In Claude Code: Skill in tools (or tools omitted so all tools are inherited).
// - In Copilot CLI: skill in copilot.tools (or tools omitted so all tools are inherited).
// - In Antigravity: read_file in tools (allows reading SKILL.md on demand).
export function skillGaps({ agents }: Inventory): string[] {
  const found: string[] = [];
  for (const { plugin, name } of agents) {
    const dir = join(repo, "plugins", plugin);
    const claudePath = join(dir, "agents", `${name}.md`);
    if (existsSync(claudePath)) {
      const content = readFileSync(claudePath, "utf8");
      const match = /^tools:\s*(.*)$/m.exec(content);
      if (match) {
        const tools =
          match[1]?.split(",").map((t) => t.trim().toLowerCase()) ?? [];
        if (!tools.includes("skill")) {
          found.push(`agent ${plugin}:${name}: missing Skill in Claude tools`);
        }
      }
    }
    const copilotPath = join(dir, ".generated", "copilot", `${name}.agent.md`);
    if (existsSync(copilotPath)) {
      const content = readFileSync(copilotPath, "utf8");
      if (/^tools:/m.test(content)) {
        if (
          !/^\s*-\s*skill\s*$/m.test(content) &&
          !/tools:.*skill/i.test(content)
        ) {
          found.push(`agent ${plugin}:${name}: missing skill in Copilot tools`);
        }
      }
    }
    const antigravityPath = join(
      dir,
      ".generated",
      "antigravity",
      `${name}.md`,
    );
    if (existsSync(antigravityPath)) {
      const content = readFileSync(antigravityPath, "utf8");
      if (/^tools:/m.test(content)) {
        if (!/^\s*-\s*read_file\s*$/m.test(content)) {
          found.push(
            `agent ${plugin}:${name}: missing read_file in Antigravity tools for skill access`,
          );
        }
      }
    }
  }
  return found;
}

if (isMain(import.meta.url, process.argv[1])) {
  const inv = inventory();
  const found = [
    ...gaps(inv, deliveries()),
    ...tierGaps(tiers(inv)),
    ...skillGaps(inv),
  ];
  for (const g of found) console.error(g);
  if (found.length) process.exit(1);
  console.log(
    `${String(inv.skills.length)} skills and ${String(inv.agents.length)} agents reach ${HARNESSES.join(", ")}, each agent at one tier and with skills`,
  );
}
