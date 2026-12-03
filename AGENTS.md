# AGENTS.md — contributor guide

This repository is a **cross-harness plugin marketplace** for AI coding assistants. It distributes a set of plugins (each plugin contains skills and optionally agents and hooks) for **Claude Code**, **GitHub Copilot CLI**, **VS Code Copilot** (agent plugins), **Codex CLI**, **opencode**, **pi**, **OMP** and **Antigravity**. What each harness gets and why: [docs/compatibility.md](docs/compatibility.md); install runbook: [docs/install.md](docs/install.md).

Read this file before making changes. Then run `make help` to see the build/validate commands.

---

## Why a single repo for two harnesses

Claude Code and GitHub Copilot CLI have converged on a shared plugin format:

- Both consume the **agentskills.io** open standard for `SKILL.md`.
- Both read a `marketplace.json` with the same schema (`name`, `owner`, `metadata`, `plugins[]`).
- The plugin manifest (`plugin.json`) is structurally similar.

But they differ in two important ways:

1. **Plugin manifest location.** Claude Code reads `.claude-plugin/plugin.json` (only). Copilot CLI tries `.plugin/plugin.json` → `plugin.json` → `.github/plugin/plugin.json` → `.claude-plugin/plugin.json` in that order.
2. **Agent file format and discovery.** Claude scans the `agents/` directory and loads **any `*.md` file** (including ones named `*.agent.md`). Copilot loads only `*.agent.md` files from its configured `agents` directory.

VS Code Copilot (agent plugins) detects a plugin with `.claude-plugin/plugin.json` as **Claude format**: it reads `agents/*.md` (any `.md`, Claude frontmatter mapped), `skills/` and `hooks/hooks.json`, and never reads `.github/plugin/plugin.json` or `.generated/`. A `.plugin/plugin.json` or root `plugin.json` would switch it to another format, so neither may exist. Hook details: [docs/guard.md](docs/guard.md). VS Code's sessions run on the Copilot harness, Copilot CLI's runtime, so for plugin purposes it is the Copilot CLI family. A difference that exists only because VS Code is an editor is `n/a`, not a gap.

Empirically tested: if you put both `foo.md` and `foo.agent.md` in the same `agents/` directory, Claude double-loads and the second one wins. So the two harnesses' agent files **must live in different directories**, and each harness must read a `plugin.json` that points to its directory.

Skills, manifests and agents are authored in the plugin they ship with. Migrated Node modules are authored as `src/**/*.mts`; `make build` emits their tracked `.mjs` files at the matching runtime paths outside `src/`, including `eslint.config.mjs`. Edit the TypeScript source, never its emitted output. Unmigrated modules and external-host JavaScript wrappers remain authored in place. Per-harness artifacts live in dot-folders and are generated too.

The other harnesses read the same sources differently (details in [docs/compatibility.md](docs/compatibility.md)):

- **Codex** resolves `.claude-plugin/marketplace.json` and the plugins' skills as-is, but reads `.codex-plugin/plugin.json` first, rejects a hooks file with `modules`, and takes agents only as TOML in `~/.codex/agents`. So the build generates `.codex-plugin/plugin.json` (pointing at `.generated/codex/hooks.json`), `.generated/codex/hooks.json` (plus a plugin's Codex-only `hooks/codex-only.json`, e.g. sounds' Stop hook), and `.generated/codex/<name>.toml`, which `scripts/install.mjs` copies.
- **opencode** (2 only) has no plugin bundles or marketplace: `scripts/install.mjs` copies skills and the generated `.generated/opencode/<name>.md` agents, writes server plugin stubs that load `plugins/guard/hooks/opencode.mjs` and `plugins/mesh/hooks/opencode.mjs`, and TUI plugin directories (`plugins/giocaizzi-hud/tui.js`, `plugins/giocaizzi-sounds/tui.js`) that load `plugins/hud/hooks/opencode-tui.mjs` and `plugins/sounds/hooks/opencode.mjs`.
- **pi** installs the whole repo as a package from the root `package.json` (`pi` key: skills and the extensions `guard`, `mesh` and `sounds` `hooks/pi.mjs`, `hud` `hooks/pi-entry.mjs` and `dev-tools/pi/subagent.mjs`, which runs the Claude-format agents as a `subagent` tool).
- **OMP** installs marketplace plugins one at a time and discovers their skills and Claude-format `agents/*.md` natively (the Claude `model`/`effort` aliases are discarded). Executable integrations are declared in the plugin's own `package.json` as `omp.extensions` (`guard`, `hud`, `mesh`, `sounds`: native factories, not pi's entries; the manifest names the entry file, `hooks/omp.mjs`, or `hooks/omp-entry.mjs` for hud's host wrapper); the root `package.json#pi` stays pi's. Subagents are OMP's native `task`, never pi's subprocess `subagent` tool. Guard enforces intercepted tool dispatch, `eval` `tool.<name>` calls included, but plain `eval` `sh()` and arbitrary code are not sandboxed ([docs/compatibility.md](docs/compatibility.md#omp)).
- **Antigravity** reads `.antigravity-plugin/plugin.json` and standard `SKILL.md` skills; `scripts/install.mjs` copies skills and the generated `.generated/antigravity/<name>.md` agents into `~/.gemini/config/` and registers lifecycle hooks (the guard's `PreToolUse` on `run_command` with native `ask`/`deny` decisions and `Stop` with `continue` decisions, and the mesh's `SessionStart`, `PreToolUse` and `Stop`) into `hooks.json`.

---

## Repository layout

```
.
├── .claude-plugin/
│   └── marketplace.json          ← ONE marketplace; both harnesses read here (Copilot uses .claude-plugin/ as a fallback for the marketplace)
│
├── src/                          ← AUTHORED TypeScript; mirrors emitted runtime paths
├── plugins/                      ← PUBLISHED PLUGINS: authored assets and emitted .mjs runtime files
│   └── <plugin>/
│       ├── .claude-plugin/
│       │   └── plugin.json            AUTHORED — Claude reads this. MUST NOT contain `skills` or `agents` fields.
│       ├── skills/                    AUTHORED — agentskills.io spec, identical for every harness
│       │   └── <skill>/
│       │       ├── SKILL.md
│       │       ├── references/        optional
│       │       └── scripts/           optional
│       ├── agents/                    AUTHORED
│       │   ├── <name>.md              Claude Code agent (Claude, VS Code and pi read it as-is)
│       │   └── <name>.yaml            optional `copilot:`, `codex:`, `opencode:` overrides
│       ├── hooks/                     ENTRIES: hooks.json (+ codex-only.json) and the thin files it names; authored scripts or emitted .mjs
│       ├── adapters/                  one host's wire format or API (opencode, pi, Codex, Antigravity, the bridge); emitted .mjs
│       ├── runtime/                   guard only: Node I/O and use-cases (handlers/, services/); emitted .mjs
│       ├── core/                      pure logic, no I/O (guard: the rule engine); emitted .mjs
│       ├── .github/plugin/plugin.json GENERATED — Copilot manifest: the Claude one + `agents: ["./.generated/copilot/"]`
│       ├── .codex-plugin/plugin.json  GENERATED — Codex manifest: the Claude one + `hooks: ./.generated/codex/hooks.json`
│       ├── .antigravity-plugin/plugin.json GENERATED — Antigravity manifest
│       └── .generated/                GENERATED — never edit
│           ├── copilot/<name>.agent.md   Copilot agents
│           ├── codex/<name>.toml         Codex agents (scripts/install.mjs copies them)
│           ├── codex/hooks.json          Codex hooks file
│           ├── opencode/<name>.md        opencode subagents (scripts/install.mjs copies them)
│           └── antigravity/<name>.md     Antigravity agents (scripts/install.mjs copies them)
│
├── scripts/
│   ├── build_agents.mjs          agents/*.md (+ .yaml) and manifests → .generated/, .github/plugin/, .codex-plugin/
│   ├── install.mjs               copies Codex agents / opencode skills, agents, and the guard/mesh and hud/sounds TUI stubs from a checkout
│   ├── parity.mjs                every skill and agent reaches every harness (run by validate.mjs)
│   └── validate.mjs              full repo invariant checks
├── tests/e2e/                    drives Copilot CLI, Codex, opencode and pi against a scripted model (`make e2e`)
├── package.json                  pi package manifest (`pi` key)
│
├── Makefile                      canonical command surface
├── AGENTS.md                     this file
└── README.md                     user-facing install + plugin/skill/agent index
```

### File ownership

| Path | Authored / Generated | Notes |
|---|---|---|
| `plugins/<plugin>/skills/<skill>/` | Authored | `SKILL.md` follows the [agentskills.io spec](https://agentskills.io/specification). |
| `plugins/<plugin>/.claude-plugin/plugin.json` | Authored | Read by Claude. **No `skills` field** (Claude rejects it) and **no `agents` field** (build provides the Copilot override separately). |
| `plugins/<plugin>/agents/<name>.md`, `<name>.yaml` | Authored | The Claude agent, and the other harnesses' overrides. |
| `plugins/<plugin>/.github/plugin/plugin.json`, `.codex-plugin/plugin.json`, `.antigravity-plugin/plugin.json` | **Generated** | Copilot, Codex and Antigravity manifests. Never edit. |
| `plugins/<plugin>/.generated/` | **Generated** | Copilot, Codex, opencode and Antigravity agents, Codex hooks file. Never edit. |
| `src/**/*.mts` | Authored | TypeScript sources; matching emitted `.mjs` paths outside `src/` are tracked and generated. `make validate` checks their synchronization without writing them. |
| `plugins/<plugin>/hooks/`, `core/` | Mixed | JSON and unmigrated scripts are authored; `.mjs` files with matching `src/` sources are generated. External-host JavaScript wrappers remain authored. See [docs/guard.md](docs/guard.md). |
| `package.json` | Authored | pi package: `pi.skills` and `pi.extensions`. |
| `plugins/{guard,hud,mesh,sounds}/package.json` | Authored | OMP: `name` `@giocaizzi-harness/<plugin>`, `private`, `omp.extensions` naming existing files inside the plugin; no `version` (OMP installs under the marketplace entry's). |
| `plugins/<plugin>/hooks/pi.mjs`, `plugins/dev-tools/pi/subagent.mjs` | Authored until migrated | pi extensions; edit matching `src/` sources once migrated. Tests live beside runtime files (`make test` globs `plugins/*/pi/*.test.mjs` too). |
| `.claude-plugin/marketplace.json` | Authored | One entry per plugin; versions must match per-plugin `plugin.json`. |

### Code layout (TypeScript plugins)

Every plugin with TypeScript (`guard`, `hud`, `mesh`, `sounds`; `dev-tools` for its two script areas) keeps one concern per module and one direction of imports, and `make lint` fails on a violation (`src/eslint.config.mts`):

| Layer | Directory | Holds | May import |
|---|---|---|---|
| Entries | `hooks/` (dev-tools: `pi/subagent.mts`, `skills/*/scripts/*.mts` entries) | The thin files other tools name by path (`hooks.json`, `package.json` `pi.extensions` and the opencode stub). They read argv and stdin, call one adapter or handler and write the answer. **Their paths never move**; `make validate` checks they exist. | everything below |
| Adapters | `adapters/` | One host's wire format or API: opencode, pi, Codex, Antigravity, the in-process bridge; I/O clients (`hud`: forge state, repo facts). | `runtime/`, `core/` |
| Runtime | `runtime/handlers/`, `runtime/services/` (guard) | Node I/O and use-cases with no harness knowledge: handlers decide, services do the files, processes, env and telemetry. | `core/`; handlers also `services/` |
| Core | `core/` | Pure logic and text: no `fs`, `child_process`, `os`, `net`, `process` or `fetch`; facts come in as arguments or through an injected runner. | `core/` only |

Rules that follow: a plugin never imports another plugin (it installs alone; copy the few lines instead, and keep the copies equal with a test such as `tests/copied-constants.test.mjs`); only an entry reads `process.argv` or exits; a module over 500 lines (a test over 1200) fails lint unless it is listed in `eslint-suppressions.json`, a list that only shrinks (`npx eslint src --prune-suppressions` after a fix). Tests sit beside the module they test; `make test` finds them in any subdirectory. Authored `.mjs` files (the Claude mods) are outside these checks. The plan and its reasoning: `docs/wip/separation-of-concerns.md`.

---

## Commands (Makefile is the only surface)

| Command | Purpose |
|---|---|
| `make help` | List all targets. |
| `make build` | Compile TypeScript to the tracked `.mjs` runtime paths, then generate `plugins/*/.generated/` and the Copilot and Codex `plugin.json`. |
| `make validate` | Build sync + plugin manifest hygiene + SKILL.md spec + marketplace ↔ disk + README ↔ disk + harness parity (`scripts/parity.mjs`: every skill and agent reaches every harness). |
| `make typecheck` | Type-check authored TypeScript without emitting runtime files. |
| `make check` | `make lint` + `make typecheck` + `make test` (standard entrypoint, run by CI on Linux). The `.ps1` script tests skip off Windows: CI's `windows-scripts` job runs them ([CI](docs/compatibility.md#verify)). |
| `make e2e` | Copilot CLI, Codex, opencode and pi against a scripted model in throwaway homes (skips a CLI that is missing; CI runs it on Linux, macOS and Windows). |
| `make contract-test MANIFEST=<abs path>` | Run contract v3 kit against a runner's manifest (one CI job in the runner's repo): [docs/guard.md](docs/guard.md#run-contract-v3). |
| `make agent-review` | Weekly agent-telemetry review without an agent; in a session use the repo-local `/agent-review` skill (`.agents/skills/`, linked from `.claude/skills/`): [docs/agent-review.md](docs/agent-review.md). |
| `make install HARNESS="codex opencode antigravity"` | Copy what Codex, opencode and Antigravity cannot take from the marketplace into their config dirs. |
| `make new-agent NAME=<name> PLUGIN=<plugin>` | Scaffold `plugins/<plugin>/agents/<name>.md` and `<name>.yaml`. |
| `make new-skill PLUGIN=<plugin> NAME=<name>` | Scaffold `plugins/<plugin>/skills/<name>/SKILL.md`. |
| `make clean` | Remove all generated files. |

**Always run `make validate` before committing.** It catches drift between sources, generated agent files, Copilot manifests, the marketplace, and the README.

Repo weight classes for `heavy.sh` live in `.heavy-weights` (`make validate`/`format*` light; `make build`/`typecheck`/`lint` medium; `make check`/`test`/`e2e` heavy).

If `make validate` fails, check the common drift points first:
- version mismatch between `plugins/<plugin>/.claude-plugin/plugin.json` and `.claude-plugin/marketplace.json`, or between `package.json` (the repo version authority) and `.claude-plugin/marketplace.json`'s `metadata.version`
- missing or stale README table rows after adding or renaming a skill or agent
- stale generated files after editing an agent, plugin manifests or a `hooks/hooks.json`; rerun `make build`, then `make validate`

## Hooks (the `guard` plugin)

`plugins/guard/hooks/hooks.json` is read by all three harnesses: Claude Code natively, Copilot CLI and VS Code as Claude-format (PascalCase events, `tool_name`/`tool_input` payload, `hookSpecificOutput.permissionDecision`). Architecture, decisions and the install/verify runbook: [docs/guard.md](docs/guard.md). Before opening a parity issue, classify the cell by [What counts as a gap](docs/compatibility.md#what-counts-as-a-gap): `n/a` and `not built` get no issue.

- `make test` runs `node --test` over every `plugins/**/*.test.mjs` (Node 22+), then `claude plugin test` for every plugin with `tests/*.test.ts` (the Claude mod). Add a test with every rule change.
- `hooks.json` may hold both `hooks` (command hooks, both harnesses) and `modules` (a Claude Code mod, which Copilot CLI and VS Code ignore). `hooks` is always an object (`{}` in a mods-only file): Copilot CLI rejects the file without one. A mod module imports `claude-code`, so keep its logic in a pure sibling file node can test (`weather.mjs`), and keep functions that take `$` declared at the top level (`claude plugin validate` rejects `$` passed to a closure).
- A hook script must never exit non-zero by accident: Copilot denies a `PreToolUse` whose hook fails. Fail open for reminders; the risky-command ask fails closed on purpose.
- Use `${CLAUDE_PLUGIN_ROOT}` in commands and `CLAUDE_PLUGIN_DATA` for state: both CLIs set them; VS Code sets only `CLAUDE_PLUGIN_ROOT`, so read `CLAUDE_PLUGIN_DATA` with a fallback.
- VS Code's deprecated Local harness ignores `matcher`: every hook of an event runs, so each script checks `tool_name` itself. One `command` field runs under bash and PowerShell, so keep it to `node "<path>" <args>`.
- Codex reads `.generated/codex/hooks.json`, generated from `hooks.json`; opencode and pi run `hooks/opencode.mjs` and `hooks/pi.mjs`, which go through `adapters/bridge.mjs` to the same handlers. A new hook script needs its event mapped in both adapters (and a case in `hooks/adapters-*.test.mjs`), or a row in docs/compatibility.md saying why not.
- The stop hook's result gate runs only a registered run's core check and its `result.checker` ([docs/guard.md](docs/guard.md#run-contract-v3)). Probe a stop with `GUARD_RESULT_GATE=off` unless you test the gate.
- `plugins/guard/core/vendor/unbash/` is the vendored `unbash` bash parser: generated by `make build` (`scripts/vendor_unbash.mjs`) from the pinned devDependency, never edited; `make validate` checks it equals the package. Upgrade and fail behaviour: [docs/guard.md](docs/guard.md) (Shell parser).
- Rules are data in `plugins/guard/core/rules.mjs`; `core/` stays pure (no I/O; `make lint` enforces it) and `core/engine.mjs` is its public facade. Bump the `guard` version (plugin.json + marketplace entry) for every behaviour change: installed caches update only on a version change.
- To probe a harness from this checkout (`claude -p "What skills are available?"`, a hook check), set `GUARD_STOP_CHECK=off` and `GUARD_LIFECYCLE=off` (or `GUARD_RULES=-stop-check,-lifecycle`): otherwise the probe's Stop hook runs `make check` and the probe tries to fix what fails, editing files here, and its session start may sweep this repo's branches and worktrees ([docs/repo-cleanup.md](docs/repo-cleanup.md)).
- Probe the guard (spawning `hooks/guard.mjs`, importing the engine) with `GUARD_OTEL=off` and `GUARD_PUSH_SCAN=off` (otherwise a probed `git push` is scanned with gitleaks): the hook otherwise posts its decisions to the collector your shell exports, and fake sessions pollute the real telemetry. `make test` sets it (and `GUARD_LIFECYCLE=off`, `GUARD_PUSH_SCAN=off`), and empties `AGENT_RUN_EVENTS_FILE` so a runner's events file gets no fake decisions; do the same in a probe.
- Every guard false ask or missed command found in telemetry or transcripts becomes a row in `plugins/guard/core/corpus.json` (the regression corpus, [docs/guard.md](docs/guard.md#regression-corpus)), with its bug id open in `corpus.test.mjs` until the fix lands.

## Session mesh (the `mesh` plugin)

`plugins/mesh` lets the sessions on one machine register, message each other and be removed on close, through files in one per-user directory (no daemon). Architecture, file formats, security model and runbook: [docs/mesh.md](docs/mesh.md).

- Same layers as the other TypeScript plugins (`core/` pure, `runtime/` I/O, `adapters/` one host each, `hooks/` and `skills/mesh/scripts/mesh.mts` entries); `make lint` enforces them. A plugin installs without `node_modules`, so its emitted modules import only node's own: no zod; the file schemas are validated in `core/schema.mts`.
- A hook or adapter never fails a turn: every error is silence. Keep it that way in a new adapter, and add a case to `adapters/*.test.mts` for the host's wire format.
- Probe a harness with `HARNESS_MESH_DIR` set to a throwaway directory, so the probe neither joins nor pollutes your real mesh. `make test` runs `tests/e2e/mesh.mjs`, a real multi-process run on a throwaway directory.
- Bump the `mesh` version (plugin.json + marketplace entry) for every behaviour change.

---

## How agents work

Each agent is two files in `plugins/<plugin>/agents/`:

| File | Required | Purpose |
|---|---|---|
| `<name>.md` | Yes | The Claude Code agent: frontmatter (`name`, `description`, `tools`, `effort`, `model`, ... per the [Claude plugin reference](https://code.claude.com/docs/en/plugins-reference#agents)) and the system prompt. Claude, VS Code and pi read it as-is. `name` equals the file name; write `description` as `"…Use when …"`. |
| `<name>.yaml` | No | Overrides for the other harnesses, one mapping per harness: `copilot:` (`name` as a display label, `tools` as a YAML array, `argument-hint`, ... per the [Copilot reference](https://docs.github.com/en/copilot/reference/custom-agents-configuration)), `codex:` (`model`, `model_reasoning_effort`, `sandbox_mode`, ...), `opencode:` (`model` as `provider/id`, `permission`, ...). Claude loads only `*.md`, so the sidecar is safe there. |

### Build behavior

```
plugins/<plugin>/.generated/copilot/<name>.agent.md   ← name, description + copilot:, body
plugins/<plugin>/.generated/codex/<name>.toml         ← name, description + codex:, body as developer_instructions
plugins/<plugin>/.generated/opencode/<name>.md        ← description, mode: subagent + opencode:, body
plugins/<plugin>/.generated/antigravity/<name>.md     ← name, description + antigravity:, body
plugins/<plugin>/.github/plugin/plugin.json           ← .claude-plugin/plugin.json + `"agents": ["./.generated/copilot/"]`
```

Only `name` and `description` carry over from the Claude file: its `tools`, `effort` and `model` are Claude values (a `model` names a Claude tier), so the other harnesses inherit the session's unless their override sets one.

---

## Design constraints (do not violate)

These are load-bearing — the layout breaks if any of them slip.

| Constraint | Why |
|---|---|
| `.claude-plugin/plugin.json` must NOT contain a `skills` field. | Claude Code rejects the manifest outright. Both harnesses auto-discover `skills/` when the field is absent. |
| `.claude-plugin/plugin.json` must NOT contain an `agents` field. | Claude's `agents` field expects file paths and overrides auto-discovery. The Copilot override (`["./.generated/copilot/"]`) lives only in `.github/plugin/plugin.json`. |
| No `.agent.md` files in `agents/`. | Claude scans `agents/` for any `*.md`; a `foo.agent.md` would be loaded and shadow `foo.md`. Empirically tested. Copilot's files live in `.generated/copilot/`. |
| Marketplace.json sits at `.claude-plugin/marketplace.json` (repo root). | Claude reads here; Copilot CLI and VS Code fall back to `.claude-plugin/marketplace.json` when looking up marketplaces. |
| `guard`, `hud`, `mesh` and `sounds` `package.json` declare `omp.extensions` naming existing files in the plugin. | OMP loads executable code only from there; pi's root `package.json` is not reused. |
| No `.plugin/plugin.json` or root `plugin.json` in a plugin. | VS Code would detect another plugin format and skip the Claude layout. |
| No `bin/` in a plugin. | claude.ai and Cowork (including account sync) don't install a plugin that has one; skills name their scripts by `${CLAUDE_PLUGIN_ROOT}` instead. |
| Skill `name` is kebab-case and equals its directory. | VS Code skips any other skill silently. |
| No Claude-only key (`modules`) reaches Codex. | Codex rejects the whole hooks file; `.generated/codex/hooks.json` is generated without it. |
| `package.json` `pi.skills` is `["./plugins/*/skills"]` and `pi.extensions` loads `plugins/guard/hooks/pi.mjs`. | pi installs the repo from it. |

`validate.mjs` enforces each of these.

---

## How to add a new skill

1. Pick a target plugin (see `README.md` or `ls plugins/`).
2. Scaffold:
   ```bash
   make new-skill PLUGIN=<plugin> NAME=<skill-name>
   ```
3. Fill in the `description` (at most 400 chars, "Use when ..." first, since the agentskills.io spec budgets about 100 tokens of metadata per skill and Claude Code's skill listing budget is 1% of the context window by default and drops the descriptions of the least-used skills first; `make validate` enforces it) and the body of `SKILL.md`, following [docs/skills.md](docs/skills.md).
4. Bump the plugin version in `plugins/<plugin>/.claude-plugin/plugin.json` and the matching entry in `.claude-plugin/marketplace.json`.
5. Add a row to the **Skills** table in `README.md`.
6. Run `make validate`.

## How to add a new agent

1. Scaffold:
   ```bash
   make new-agent NAME=<agent-name> PLUGIN=<plugin>
   ```
2. Edit the scaffolded files in `plugins/<plugin>/agents/`:
   - `<agent-name>.md` — set `description` (trigger phrase), `tools`, `model`, and write the system prompt below the frontmatter.
   - `<agent-name>.yaml` — the Copilot `tools` list and any Copilot, Codex or opencode keys; delete it if none are needed.
3. Run `make build` to generate the per-harness files.
4. Add a row to the **Agents** table in `README.md`.
5. Run `make validate`.

## Required reading for skills and agents

Every new or changed skill, agent, hook message or brief follows [The new rules of context engineering for Claude 5 generation models](https://claude.dev/blog/the-new-rules-of-context-engineering-for-claude-5-generation-models/) and [Lessons from building Claude Code: how we use skills](https://claude.dev/blog/lessons-from-building-claude-code-how-we-use-skills/). The house rules drawn from them are in [docs/skills.md](docs/skills.md).

## How to update a skill or agent

| Change | Steps |
|---|---|
| Edit a skill body | Edit `plugins/<plugin>/skills/<skill>/SKILL.md`. Bump plugin version. Run `make validate`. |
| Edit an agent prompt | Edit `plugins/<plugin>/agents/<agent>.md`. Run `make build`, then `make validate`. |
| Add a tool to an agent | Edit `tools` in `<agent>.md` and/or `copilot:` in `<agent>.yaml`. Run `make build`, then `make validate`. |
| Bump a plugin version | Edit `plugins/<plugin>/.claude-plugin/plugin.json` + the matching marketplace entry. If the change also bumps the marketplace metadata version, keep the root `package.json` version in sync with that repo version (`package.json` holds the version authority and must equal `.claude-plugin/marketplace.json`'s `metadata.version`). Run `make build` to refresh `.github/plugin/plugin.json`, then `make validate`. |
| Rename or remove a plugin | Update `marketplace.json`, delete the plugin dir, update the README tables, run `make validate`. |

---

## Versioning

Use semantic versioning (MAJOR.MINOR.PATCH) at three levels:

| What changed | Bump the version in |
|---|---|
| Skill content (in any plugin) | `plugins/<plugin>/.claude-plugin/plugin.json` **and** the matching entry in `.claude-plugin/marketplace.json`. The Copilot manifest is regenerated by `make build`. |
| Agent body or frontmatter | The plugin that owns the agent (same as above). |
| Cross-cutting / new plugin / marketplace shape | `.claude-plugin/marketplace.json#metadata.version`, the root `package.json#version` (the repo's version authority, which must equal `metadata.version`), plus any affected per-plugin `plugin.json` files. |

`validate.mjs` flags any mismatch between per-plugin Claude `plugin.json`, Copilot `plugin.json`, the marketplace entry, and the root `package.json` repo version (which must equal `.claude-plugin/marketplace.json`'s `metadata.version`).

**Parallel PRs on one plugin.** Two open PRs must never bump the same plugin (or the repo version) to the same number: identical bumps merge without a conflict, and an installed cache updates only on a version change, so the second merge would ship under a version users already have. Bump as the last commit before marking the PR ready, re-check `main`'s version of the plugin right before arming the merge (`git fetch && git show origin/main:plugins/<plugin>/.claude-plugin/plugin.json`), and when a parallel PR took that number first, merge `main` in, take the next free version, then `make build` and `make validate`.

---

## Installation reference

Full runbook: [docs/install.md](docs/install.md).

| Harness | Install marketplace | Install one plugin |
|---|---|---|
| Claude Code | `/plugin marketplace add giocaizzi/harness` | `/plugin install <plugin>@giocaizzi-harness` |
| GitHub Copilot CLI | `copilot plugin marketplace add giocaizzi/harness` | `copilot plugin install <plugin>@giocaizzi-harness` |
| VS Code Copilot | Add `giocaizzi/harness` to `chat.plugins.marketplaces` | `@agentPlugins` in the Extensions view, or **Chat: Install Plugin From Source** |
| Codex CLI | `codex plugin marketplace add giocaizzi/harness` | `codex plugin add <plugin>@giocaizzi-harness`; agents: `make install HARNESS=codex` |
| opencode | — | `make install HARNESS=opencode` from a clone |
| pi | — | `pi install git:github.com/giocaizzi/harness` (the whole repo) |
| OMP | `omp plugin marketplace add giocaizzi/harness` | `omp plugin install <plugin>@giocaizzi-harness`; `/reload-plugins` for skills and agents, restart for a new extension |
| Antigravity | — | `make install HARNESS=antigravity` from a clone |

The repo-root `.claude-plugin/marketplace.json` is what both CLI harnesses fetch. Each plugin then exposes the right manifest to the right harness via `.claude-plugin/plugin.json` (Claude) and `.github/plugin/plugin.json` (Copilot).

---

## Reference

- Claude Code — [plugins](https://code.claude.com/docs/en/plugins) · [plugin reference](https://code.claude.com/docs/en/plugins-reference) · [marketplaces](https://code.claude.com/docs/en/plugin-marketplaces) · [subagents](https://code.claude.com/docs/en/sub-agents)
- GitHub Copilot CLI — [about plugins](https://docs.github.com/en/copilot/concepts/agents/copilot-cli/about-cli-plugins) · [plugin reference](https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-plugin-reference) · [custom agents](https://docs.github.com/en/copilot/reference/custom-agents-configuration)
- VS Code Copilot — [agent plugins (preview)](https://code.visualstudio.com/docs/copilot/customization/agent-plugins) · [agent skills](https://code.visualstudio.com/docs/copilot/customization/agent-skills)
- Codex CLI — [plugins](https://learn.chatgpt.com/docs/plugins) · [hooks](https://learn.chatgpt.com/docs/hooks) · [subagents](https://learn.chatgpt.com/docs/agent-configuration/subagents)
- opencode — [plugins](https://opencode.ai/docs/plugins/) · [agents](https://opencode.ai/docs/agents/) · [skills](https://opencode.ai/docs/skills/)
- OMP — [oh-my-pi](https://github.com/can1357/oh-my-pi)
- pi — [packages](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/packages.md) · [extensions](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/extensions.md)
- Agent Skills standard — [agentskills.io](https://agentskills.io/specification)
