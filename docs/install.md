# Install, update and verify

Runbook for every supported harness. What each one gets: [compatibility.md](compatibility.md). The hooks need `node` 22+ on PATH; everything works on macOS, Linux and Windows.

Plugins: `foundations`, `infra`, `python`, `go`, `javascript`, `dev-tools`, `guard`, `hud`, `mesh`, `sounds` (`mesh` in every harness; `hud` does something in Claude Code, pi and OMP, running subagents in opencode; `sounds` in Claude Code, pi, OMP, Codex and opencode).

## Claude Code

```bash
claude plugin marketplace add giocaizzi/harness
claude plugin install dev-tools@giocaizzi-harness   # and foundations, infra, python, go, javascript, guard, hud, mesh, sounds
```

Update: `claude plugin marketplace update giocaizzi-harness`; an installed plugin updates when its version changes. Check: `/plugin` lists them, `/agents` shows `scout`. Old versions stay in the plugin cache: `sweep-stale.sh --plugins` (dev-tools `host-hygiene`) lists them, and keeps any version a session started before the update may still run. It covers every marketplace in the cache; add `--marketplace giocaizzi-harness` to leave other marketplaces' plugins alone. Once every open session ran `/reload-plugins`, `sweep-stale.sh --plugins --marketplace giocaizzi-harness --after-reload --apply` removes this marketplace's old versions.

## GitHub Copilot CLI

```bash
copilot plugin marketplace add giocaizzi/harness
copilot plugin install dev-tools@giocaizzi-harness
```

Update: `copilot plugin marketplace update giocaizzi-harness`. Check: `copilot plugin list`, `/agent` shows `scout`.

## VS Code Copilot

Settings (`chat.plugins.enabled` on): `"chat.plugins.marketplaces": ["giocaizzi/harness"]`, then install from `@agentPlugins` in the Extensions view or **Chat: Install Plugin From Source**. In the Copilot harness a plugin's hooks run as in Copilot CLI, and `chat.useHooks` does not stop them; the deprecated Local harness runs them only with `chat.useHooks` on. Check: **Chat: Open Agent Customizations**. VS Code also loads plugins Copilot CLI installed.

## Codex CLI

Plugins (skills, the guard's hooks, the mesh's hooks and sounds' Stop hook) come from the marketplace; agents from a checkout, since Codex plugins carry none.

```bash
codex plugin marketplace add giocaizzi/harness
codex plugin add dev-tools@giocaizzi-harness        # and foundations, infra, python, go, javascript, guard, mesh, sounds
git clone https://github.com/giocaizzi/harness ~/.local/share/giocaizzi-harness
make -C ~/.local/share/giocaizzi-harness install HARNESS=codex   # agents -> ~/.codex/agents, guard prompt rules -> ~/.codex/rules ($CODEX_HOME)
```

The prompt rules (`rules/giocaizzi-guard.rules`) make Codex itself ask before a plain risky command (`rm -rf build`, `git reset --hard`); without them, when they are older than the installed guard, or when the session's approvals go to Codex's AI reviewer (`approvals_reviewer`, `--approve-for-me`), the guard denies those commands instead.

Then trust the guard's, mesh's and sounds' hooks once per version: `/hooks` in a Codex session, review, trust. Untrusted plugin hooks are skipped.

Update: `codex plugin marketplace upgrade`, then `git -C ~/.local/share/giocaizzi-harness pull` and the `make install` line again. Check: `codex plugin list` shows the plugins installed; `codex debug prompt-input hi` lists `dev-tools:*` skills; in a uv project, asking Codex to run `pip install x` is blocked with "This repo uses uv"; asking it to run `rm -rf build` shows Codex's approval prompt with "guard: recursive delete".

## opencode

> **opencode 2 only.** The guard, sounds and hud plugins use opencode 2's plugin API (`@opencode/cli`). On opencode 1 they do not load, so **opencode 1 has no guard**: risky and denied commands run unchecked there. Upgrade to opencode 2 before installing.
>
> **`--auto` and `--yolo` approve the guard's asks.** The guard asks through opencode's own permission prompt, and `opencode run --auto` (or `--yolo`) approves every prompt in the client, where the guard cannot see the flag. For such runs set `GUARD_UNATTENDED=1` in the environment that starts opencode, so every risky command is denied instead ([guard.md](guard.md#unattended-and-auto-approve-runs)). Deny rules (pip, protected paths, run registration) hold either way.

opencode has no plugin marketplace, so everything comes from a checkout:

```bash
git clone https://github.com/giocaizzi/harness ~/.local/share/giocaizzi-harness
make -C ~/.local/share/giocaizzi-harness install HARNESS=opencode
```

That copies the skills to `~/.config/opencode/skills/`, the agents to `~/.config/opencode/agents/`, writes `~/.config/opencode/plugins/giocaizzi-guard.js` and `giocaizzi-mesh.js`, server plugin stubs that load `plugins/guard/hooks/opencode.mjs` and `plugins/mesh/hooks/opencode.mjs` from the checkout, and `plugins/giocaizzi-hud/tui.js` and `plugins/giocaizzi-sounds/tui.js`, TUI plugin stubs that load `plugins/hud/hooks/opencode-tui.mjs` and `plugins/sounds/hooks/opencode.mjs` (`$XDG_CONFIG_HOME` moves all of them). It takes out the hud entry an earlier install added to `tui.json`, and the one opencode 2 migrated from it into `cli.json`, leaving the rest of those files (it never creates either). A skill or agent of the same name already there is replaced; the installer records what it wrote in `.giocaizzi-harness.json` and removes what a later run no longer ships. These plugins need opencode 2: on opencode 1 the guard, sounds and hud do not load, so the guard does not run there.

Update: `git pull` in the checkout (the guard updates with it), then the `make install` line again for skills and agents. Check: `opencode debug skill` lists `ship`; `opencode agent list` shows `scout`.

## pi

```bash
pi install git:github.com/giocaizzi/harness
```

pi reads the repo's `package.json`: every plugin's skills and five extensions: the guard, the mesh, a `subagent` tool that runs `scout`, `driver`, `reviewer`, `escalate` and `api-reviewer` in their own pi sessions, hud's reply rewrites and sounds' alerts. Update: `pi update --extensions`. Check: `pi list` shows the package; `/skill:ship` loads a skill; asking for a scout runs the `subagent` tool.

## OMP

[OMP](https://github.com/can1357/oh-my-pi) installs plugins one by one from the Claude-format marketplace, so skills and agents need nothing else. `guard`, `hud`, `mesh` and `sounds` also carry a native extension, declared in the plugin's own `package.json` (`omp.extensions`):

```bash
omp plugin marketplace add giocaizzi/harness
omp plugin install dev-tools@giocaizzi-harness   # and foundations, infra, python, go, javascript, guard, hud, mesh, sounds
```

Do not use `pi install` or pi's root `package.json` for OMP. Subagents there are OMP's native `task`, questions its `ask`, and a skill is loaded by reading `skill://<name>`; pi's `subagent` and `ask_question` tools are not loaded. The Claude `model` and `effort` values in the agent files are discarded, so agents run on the session's model unless your own OMP configuration overrides a role.

Reload and update: `/reload-plugins` in a session refreshes skills, agents and MCP servers. An extension is loaded once per process, so after installing or upgrading `guard`, `hud`, `mesh` or `sounds`, restart OMP. Update from the marketplace with `omp plugin upgrade`; `omp plugin list` and `omp plugin doctor` (`--fix` repairs) check what is installed. Flags from `omp plugin --help`: `--scope user` (default) or `--scope project` for where a plugin installs, `--dry-run` to preview an install, uninstall or upgrade, `--force` to reinstall, `--json` for machine output. The marketplace and plugin names above are not checked against a live listing yet.

What the guard covers, and what it cannot: [compatibility.md](compatibility.md#omp). In short, it enforces the tools OMP dispatches, including `tool.bash` and the other tools called from `eval`; plain `sh()` and other code run inside `eval` are not tool calls and are not sandboxed.

Check (the integrator runs these and records the result in the PR; nothing here is a claim that they have run): `omp plugin list` shows the plugins; a skill loads with a `skill://<name>` read; in a uv project, a `bash` call of `pip install x` is denied with "This repo uses uv" and a risky `rm -rf` asks first (denied with no UI). The scripted-model proof runs in an isolated home through `omp plugin marketplace add "$PWD"` from a checkout, with no real model and no real credentials.

## Antigravity

```bash
git clone https://github.com/giocaizzi/harness ~/.local/share/giocaizzi-harness
make -C ~/.local/share/giocaizzi-harness install HARNESS=antigravity
```

That copies the skills to `~/.gemini/config/skills/`, the agents to `~/.gemini/config/agents/`, and registers the guard's `PreToolUse` hook (for `run_command` with native `ask`/`deny` decisions) and `Stop` hook into `~/.gemini/config/hooks.json` (`$GEMINI_CONFIG_DIR` moves all of them).

Update: `git pull` in the checkout, then `make install HARNESS=antigravity` again. Check: `/agents` shows `scout`; running `pip install x` in a uv repo is denied with the guard's reason.

## Skills only, with gh skill

```bash
gh skill install giocaizzi/harness <skill> --agent opencode|antigravity|pi --scope user
```

`gh skill` (gh 2.90+, a preview) copies one skill (or every skill with `--all`) into that harness's skills directory. It installs skills only, not agents, hooks, the guard or the other extensions, so it does not replace `make install` or `pi install` for those harnesses. This repo has no release tag, so it installs from the default branch HEAD; `gh skill update` refreshes it.

## A plugin removed from the marketplace

A plugin can leave this marketplace, for example when it moves to a separate plugin repository (the `factory` plugin did in 4.0.0). In Claude Code (checked with 2.1.318 in a throwaway `HOME`, with a git-sourced marketplace):

- After `claude plugin marketplace update giocaizzi-harness`, the installed copy stays in the plugin cache but no longer loads: `claude plugin list` shows `failed to load: Plugin <name> not found in marketplace giocaizzi-harness`. `claude plugin update <name>@giocaizzi-harness` fails with `Plugin "<name>" not found`, and a fresh install with `Plugin "<name>" not found in marketplace "giocaizzi-harness"`.
- A plugin from any marketplace that depends on `<name>@giocaizzi-harness` (or on the bare `<name>` inside this marketplace) fails to load too, with `Dependency "<name>@giocaizzi-harness" is not installed`. Installing the moved plugin from its new marketplace does not satisfy it: a dependency names its marketplace, so the depending plugin's manifest has to name the new one.
- While the stale entry is installed, `claude plugin prune` refuses to run (`cannot determine orphans`).

To move over:

```bash
claude plugin marketplace add <owner>/<new-repo>
claude plugin install <name>@<new-marketplace>
claude plugin uninstall <name>@giocaizzi-harness
```

Install the new one before uninstalling the old one when the moved plugin depends on plugins from here (as `factory` does on `dev-tools` and `guard`). Those were auto-installed as its dependencies, and uninstalling the old copy with nothing else depending on them marks them unneeded, so a later `claude plugin prune` would remove them. With the new copy installed first and declaring them as `dev-tools@giocaizzi-harness` and `guard@giocaizzi-harness`, `prune` keeps them. Its marketplace needs `allowCrossMarketplaceDependenciesOn: ["giocaizzi-harness"]` for Claude Code to install them with it; without that, the plugin installs but does not load until they are installed. The uninstalled version's cache directory stays on disk, marked orphaned (`.orphaned_at`).

Copilot CLI, VS Code and Codex were not probed: uninstall the plugin there with their own plugin command, then install it from its new marketplace. For Codex agents, opencode and Antigravity, re-running `make install` after `git pull` removes the files an earlier run installed that the checkout no longer ships. pi installs the whole repo, so the plugin's skills and agents leave with the package update (`pi update --extensions`, above).

`api` was replaced by `foundations` in 5.0.0, and its `fastapi` and `sqlalchemy` skills moved to `python`. In Claude Code, install the new plugin before uninstalling the old one, so `api-reviewer` stays available, and update `python` so the two skills appear (they show up only through its version change):

```bash
claude plugin marketplace update giocaizzi-harness
claude plugin install foundations@giocaizzi-harness
claude plugin update python@giocaizzi-harness
claude plugin uninstall api@giocaizzi-harness
```

Then remove a stale `"api@giocaizzi-harness": true` entry from `enabledPlugins` in your Claude settings (it keeps erroring otherwise), and add `foundations@giocaizzi-harness` there if you list plugins explicitly. On Copilot CLI use the same steps with `copilot plugin` (`install`, `update`, `uninstall`); in VS Code use the Extensions view. On Codex run `codex plugin add foundations@giocaizzi-harness`, then `codex plugin remove api@giocaizzi-harness`, and `make install HARNESS=codex` again (the agent keeps its name). opencode and Antigravity copy files: `git pull`, then `make install HARNESS=opencode` or `HARNESS=antigravity` replaces the skills. pi reads the checkout: `pi update`.

## From a checkout (development)

```bash
claude --plugin-dir ./plugins/guard                      # Claude Code, one plugin
copilot plugin marketplace add "$PWD"                    # Copilot CLI, then install <plugin>@giocaizzi-harness
codex plugin marketplace add "$PWD"                      # Codex, then codex plugin add <plugin>@giocaizzi-harness
make install                                             # Codex agents, opencode skills/agents/guard, Antigravity
pi install "$PWD"                                        # pi, loads the checkout in place
omp plugin marketplace add "$PWD"                       # OMP, then omp plugin install <plugin>@giocaizzi-harness
```

VS Code: `"chat.pluginLocations": { "/abs/path/plugins/guard": true }`.

To try one without touching your own config, give the harness a throwaway home: `CODEX_HOME`, `COPILOT_HOME`, `XDG_CONFIG_HOME` (opencode), `PI_CODING_AGENT_DIR` (pi), and for OMP a throwaway `HOME` and its own config and agent directories (never your own). `make e2e` does exactly that for Copilot CLI, Codex, opencode, pi and OMP.

## Verify

```bash
make check   # manifests, generated files, skills, README sync, harness parity, node tests, `claude plugin test`
make e2e     # Copilot CLI, Codex, opencode, pi, OMP against a scripted model; no login needed
```

`make e2e` skips a CLI that is not on `PATH`, and opencode 1, whose plugin API the guard, sounds and hud plugins no longer speak; `E2E_REQUIRE=1` makes either fail. CI runs the exact versions in `E2E_CLIS` (`.github/workflows/ci.yml`). `make e2e E2E_HARNESSES=omp` runs only OMP. OMP uses the native 19.2.1 executable from the [official release](https://github.com/can1357/oh-my-pi/releases/tag/v19.2.1), not the npm package (which also needs Bun). CI pins its checksum on each OS. To run the four npm CLIs without a global install, let `npx` fetch them into its cache and put them on `PATH` for one run:

```bash
npx -y -p @github/copilot -p @openai/codex -p @opencode/cli -p @earendil-works/pi-coding-agent -c "make e2e"
```

OMP's smoke installs all marketplace plugins, then proves direct and eval-wrapped
guard denials, multi-path protection, skill hints and real stop continuation.
RPC checks that hud draws no footer and the task tool's resolved models; a POSIX pseudo-terminal
checks display-only reply rewrites against unchanged sessions and provider
requests. macOS checks recorded sound dispatch, never audibility. Windows runs
the UI-off checks only; its interactive UI proof remains a [tracked parity gap](https://github.com/giocaizzi/harness/issues/447).
