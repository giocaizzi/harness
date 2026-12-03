<div align="center">

# harness

**Personal plugin marketplace for AI coding assistants.**

[![CI](https://github.com/giocaizzi/harness/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/giocaizzi/harness/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

</div>

---

My personal marketplace with plugins for AI coding assistants, including skills, agents, slash commands and more.

Works with [Claude Code](https://code.claude.com/), [GitHub Copilot CLI](https://github.com/features/copilot/cli), [VS Code](https://code.visualstudio.com/) Copilot, [Codex CLI](https://github.com/openai/codex), [opencode](https://opencode.ai/), [pi](https://pi.dev/), [OMP](https://github.com/can1357/oh-my-pi) and [Antigravity](https://antigravity.google/), on macOS, Linux and Windows. What each harness gets: [docs/compatibility.md](docs/compatibility.md).

**New here?** [Quickstart](docs/quickstart.md) (install, what you'll see, first task) · [Usage guide](docs/usage.md) (every skill, agent, command and setting, and how to call each).

## Available plugins

| Plugin | Description |
|---|---|
| [`foundations`](plugins/foundations/README.md) | Language-neutral design and practice: DDD, system design, architecture fitness, API design, design patterns; plus the `api-reviewer` agent. |
| [`infra`](plugins/infra/README.md) | Infrastructure as code and containers: Terraform and OpenTofu, Docker, Kubernetes, Helm and operators. |
| [`python`](plugins/python/README.md) | Python development and testing best practices, FastAPI, SQLAlchemy. |
| [`go`](plugins/go/README.md) | Go development and testing best practices. |
| [`javascript`](plugins/javascript/README.md) | JavaScript/TypeScript, React, Next.js. |
| [`dev-tools`](plugins/dev-tools/README.md) | General development tooling — git, GitHub, conventional commits, semantic versioning. |
| [`guard`](plugins/guard/README.md) | Guardrail hooks for every harness — skill enforcer, commit-title guard, host guard, pip deny, risky-command ask, `make check` on stop. |
| [`hud`](plugins/hud/README.md) | Heads-up display — token-weather band and pane, PR and CI strip, tool-naming spinner (Claude Code); status line for Claude Code and pi; running subagents in opencode's TUI; reply rewrites: clickable references, paths, commits and URLs, work-item states, pass/fail, masked secrets, local times (Claude Code in colour, pi); OMP-style tool cards, concise tool rows, diff gutter, markdown and code frame styling and a Catppuccin theme (Claude Code); Claude-style focus view, a prompt's tool calls as one line (OMP). |
| [`mesh`](plugins/mesh/README.md) | Session mesh — the coding-agent sessions on one machine register, find peers, message one or broadcast, and are removed on close; messages reach the model at its next turn boundary, and a direct message wakes an idle Claude Code, OMP or pi session (capped). No daemon. |
| [`sounds`](plugins/sounds/README.md) | Toasts and configurable sounds for limits, context, cache expiry and every way a turn ends (Claude Code; pi, Codex and opencode with the default clips). |

Each plugin's README lists the skills, agents and hooks it ships.

---

## Compatibility

| | Claude Code | Copilot CLI | VS Code | Codex | opencode | pi | OMP | Antigravity |
|---|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|
| Skills | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| Agents | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| Guardrails (`guard`) | ✅ | ✅ | 🟡 not run live on the Copilot harness | ✅ | ✅ | ✅ | 🟡 not raw `eval` code | 🟡 denies and stop checks; no hints, lint, keep-awake or session-start work |
| Denial log to Grafana (`guard`) | ✅ | ✅ | 🟡 | ✅ | ✅ | ✅ | ✅ | ✅ |
| Confirm risky commands | ✅ | ✅ | 🟡 not run live on the Copilot harness | 🟡 plain forms; others denied | ✅ | ✅ | ✅ | ✅ |
| Non-stalling prompt timeout (`guard`) | ✅ 60s timeout | — | — | — | ✅ 60s timeout | ✅ 60s timeout | ✅ | — |
| Status line (`hud`) | ✅ | — | — | — | — | ✅ | ✅ | — |
| Reply rewrites: links, paths, commits, states, pass/fail, secrets (`hud`) | ✅ | — | — | — | — | 🟡 no colour | 🟡 display only, interactive | — |
| Live HUD band and pane (`hud`) | ✅ | — | — | — | — | — | — | — |
| Sounds and toasts (`sounds`) | ✅ | — | — | 🟡 | 🟡 | ✅ | 🟡 | — |
| Session mesh: register, list, message, broadcast (`mesh`) | ✅ | ✅ | 🟡 not run live on the Copilot harness | ✅ | ✅ | ✅ | ✅ | 🟡 no close hook; the sweep removes it |

✅ supported · 🟡 partial (OMP's guard enforces the tools OMP dispatches, not arbitrary code run inside `eval`: [limits](docs/compatibility.md#omp)) · — the harness has no way to do it. Runs on macOS, Linux and Windows. Details, reasons and open issues: [docs/compatibility.md](docs/compatibility.md).

---

## Install

| Harness | Install |
|---|---|
| Claude Code | `claude plugin marketplace add giocaizzi/harness`, then `claude plugin install <plugin>@giocaizzi-harness` |
| GitHub Copilot CLI | `copilot plugin marketplace add giocaizzi/harness`, then `copilot plugin install <plugin>@giocaizzi-harness` |
| VS Code Copilot | `"chat.plugins.marketplaces": ["giocaizzi/harness"]`, then install from `@agentPlugins` |
| Codex CLI | `codex plugin marketplace add giocaizzi/harness`, then `codex plugin add <plugin>@giocaizzi-harness`; agents: `make install HARNESS=codex` from a clone |
| opencode | `make install HARNESS=opencode` from a clone |
| pi | `pi install git:github.com/giocaizzi/harness` |
| OMP | `omp plugin marketplace add giocaizzi/harness`, then `omp plugin install <plugin>@giocaizzi-harness`; restart after installing `guard`, `hud`, `mesh` or `sounds` |
| Antigravity | `make install HARNESS=antigravity` from a clone |

The `hud` mod draws the status line and the agent-panel rows; no settings entry is needed ([docs/hud.md](docs/hud.md#install)). Updating, verifying, trusting Codex hooks and running from a checkout: [docs/install.md](docs/install.md).

---

## Contributing: required reading

Every new skill or agent follows [The new rules of context engineering for Claude 5 generation models](https://claude.dev/blog/the-new-rules-of-context-engineering-for-claude-5-generation-models/) and [Lessons from building Claude Code: how we use skills](https://claude.dev/blog/lessons-from-building-claude-code-how-we-use-skills/). The house rules drawn from them are in [docs/skills.md](docs/skills.md).

---

## References

- Claude Code — [plugins](https://code.claude.com/docs/en/plugins) · [marketplaces](https://code.claude.com/docs/en/plugin-marketplaces)
- GitHub Copilot CLI — [plugins overview](https://docs.github.com/en/copilot/concepts/agents/copilot-cli/about-cli-plugins) · [marketplace setup](https://docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot/plugins-marketplace)
- VS Code — [agent plugins](https://code.visualstudio.com/docs/copilot/customization/agent-plugins)
- Codex CLI — [plugins](https://learn.chatgpt.com/docs/plugins) · [hooks](https://learn.chatgpt.com/docs/hooks) · [subagents](https://learn.chatgpt.com/docs/agent-configuration/subagents)
- opencode — [plugins](https://opencode.ai/docs/plugins/) · [skills](https://opencode.ai/docs/skills/) · [agents](https://opencode.ai/docs/agents/)
- OMP — [oh-my-pi](https://github.com/can1357/oh-my-pi)
- pi — [packages](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/packages.md) · [extensions](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/extensions.md)
- Antigravity — [customizations](https://antigravity.google/)
- Agent Skills — [specification](https://agentskills.io/specification)
