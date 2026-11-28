# Plan: separation of concerns across the plugins' TypeScript

Status: approved and implemented across the lane PRs (see "Implementation notes" at the end for what differs from the plan). Baseline: `origin/main` at `85fdd34c` (guard run contract 3, #434, already landed). Line numbers below are at that commit; after `engine.mts` line ~2890 they drift by at most 30 lines from older snapshots. Owner skills: architecture-fitness (enforcement), design-patterns (module shapes), docs-sync (docs that name moved paths).

## 1. Scope and constraints that shape every step

In scope: `src/plugins/guard`, `hud`, `sounds`, and dev-tools' two TypeScript areas (`pi/`, `skills/host-hygiene/scripts/`). `go`, `python`, `javascript`, `infra` and `foundations` hold no runtime code (eval `scaffold.sh` files and reference configs only); nothing to do there. Non-goals: behaviour, hook contracts, manifests, `src/scripts` and `src/tests` except import-path fixes and enforcement.

Constraints found in the repo (each one removes an option):

| Constraint | Evidence | Consequence |
|---|---|---|
| Entry paths are public and pinned | `plugins/guard/hooks/hooks.json` (`guard.mjs`, `stop.mjs`, `lint.mjs`, `awake.mjs`, `mod.mjs`), `.generated/codex/hooks.json`, sounds `codex-only.json` (`codex.mjs`), `package.json` `pi.extensions` (`guard/hooks/pi.mjs`, `hud/hooks/pi-entry.mjs`, `sounds/hooks/pi.mjs`, `dev-tools/pi/subagent.mjs`), opencode stubs and `tui.json` written by `src/scripts/install.mts:173`, a user's `statusLine.command` (`hud/hooks/statusline.mjs`), `lifecycle.mts` locating `dev-tools/.../repo-sweep.mjs` by path, `checker.mts:268` spawning `checker-run.mjs` by sibling URL | Entry files keep their paths and become thin. Internals move; entries do not. |
| A plugin installs alone | Claude, Copilot and Codex cache one plugin dir each | No runtime import between plugins is possible. "Shared" code is either duplicated or vendored at build time (section 4.5). |
| Authored `.mjs` files import emitted modules by path | `hud/hooks/{mod,agents,context,footer,tools}.mjs` import `./weather.mjs`, `./rewrite.mjs`, `./links.mjs`, `./markup.mjs`; `guard/hooks/mod.mjs` imports `../core/{engine,otel,rules}.mjs`; `hud/hooks/pi-entry.mjs` imports `./pi.mjs`; `opencode-tui.mjs` imports `./opencode-agents.mjs`; `src/scripts/install.mts` imports `guard/hooks/guard.mjs` (for `CODEX_RULES`) and `core/engine.mjs`; `src/scripts/parity.mts` imports `dev-tools/pi/subagent.mjs` | Every move lists the authored importers it must edit. ESLint ignores `**/*.mjs` (`eslint.config.mjs`), so those files are outside any lint-based rule. |
| Tests are discovered by non-recursive globs | `Makefile`: `plugins/*/core/*.test.mjs plugins/*/hooks/*.test.mjs plugins/*/pi/*.test.mjs` | A test moved into a new directory silently stops running. Test discovery is fixed first (step P0). |
| CI names test files and counts | `.github/workflows/ci.yml` Windows job: `result.test.mjs checker.test.mjs session.test.mjs` with `--test-name-pattern='^result check:'` and `# tests 26`; `registration.test.mjs` x2 + `kit.test.mjs` with a floor of 30; `win32.test.mjs` with `# tests 2`; `tests/repo-sweep.test.mjs` with `# tests 23` | Splitting a test file means updating these paths in the same PR; the counts prove nothing was lost. Only CI's Windows leg verifies them (not runnable locally). |
| Modules compute paths from their own location | `contract.mts:23`, `describe.mts:176` (`new URL("..")` = plugin root), `stale.mts:18` (`PLUGIN_ROOT`), `telemetry.mts:34` (guard version), `guard.mts:242`, `checker.mts:268`, `dev-tools/pi/constants.mts:5`, `sounds/hooks/play.mts:8` (clips dir) | Moving one of these one directory deeper breaks it silently. Step G1 centralises them in one `pluginRoot` helper per plugin before anything moves. |
| Entry code lives inside library modules | `import.meta.url === argv[1]` blocks in `guard.mts:1968`, `stop.mts:1222`, `lint.mts:152`, `awake.mts:160`, `statusline.mts:233`, `codex.mts:132`, `repo-sweep.mts:1508`, `memory-lint.mts:156` | The entry block moves to a thin entry file at the pinned path; the library moves. Tests import the library, so they stay free of side effects. |

## 2. Audit

Concern vocabulary: **parse** (wire/payload/shell/CLI), **policy** (rules, decisions), **I/O** (fs, process, network), **state** (persistence, locks, counters), **telemetry**, **harness** (a host's wire format or API), **format** (messages, text, ANSI).

### 2.1 guard (22.5k lines incl. tests; the problem)

`core/` claims to be pure ("`core/engine.mjs` stays pure (no I/O)", AGENTS.md, docs/guard.md). It nearly is: only `core/otel.mts` does I/O (global `fetch`, env). The real problem is that `engine.mts` is a whole product in one file and `hooks/` holds three different layers.

**`core/engine.mts` (4867 lines).** Mixes, in file order:

| Lines | Concern | Content |
|---|---|---|
| 63-215 | parse | shell view of a command: `analysis` cache, `levels`, `executable`, `gitPlain`, `pipelines` |
| 194-215, 358-397 | policy | risky-rule matching (`pipelineHit`, `riskyMatch`, `deniedBy`, `deniedDir`) |
| 216-357 | policy + parse | commit/PR title rules (`TITLED`, `titleIn`, `titlesOf`, `badTitle`) |
| 399-724 | parse | loop expansion, `cd`/variable/path resolution (`expandLoops`, `levelSegments`, `expandPath`, `cdDirs`) |
| 664-724, 1005-1044, 1130-1206, 1366-1403 | parse | delete/tag/ref/remote-delete target extraction |
| 725-776 | policy | temp-path test |
| 777-1129, 1130-1431, 2398-2423, 2632-2726 | facts via injected runner | worktree, branch, tag, ref, remote-branch, regenerable facts (`worktreeFact`, `branchFact`, `tagFact`, `remoteDeleteFact`, `regenFacts`): async git and gh calls, no direct I/O |
| 1432-1692 | facts + policy | push scan (gitleaks facts, `evaluatePushScan`) |
| 1693-1967 | facts + policy | pr-batch (`prBatchFacts`, `openOverlaps`, `evaluatePrBatch`) |
| 1968-2397 | facts + parse | stacked-PR hints (`stackTargets`, `stackFacts`, `stackEarlyFacts`) |
| 2424-2631 | parse + policy | lease-push allow-list (`leaseKind`, `movesHead`, `leaseSteps`, `pushFacts`) |
| 2707-2853 | policy + format | safe-delete exemptions and `summary` (readable asks) |
| 2854-2941 | parse | shell edits (`shellEdit`, `inPlaceFiles`) |
| 2942-3349 | policy | protected paths (`protectedWrite`, `protectedPathHit`, glob/brace/segment matching) |
| 3350-3410 | parse | plain reads (`pureRead`) |
| 3411-3990 | parse + policy | `gh` reading and approval-label guard: `plainGh`, `ghAction`, `hidesGh`, `ghHidden`, `ghUnseen`, `touchesApprovalLabel`, `ghBuildsLabelFlag`, glob helpers (580 lines) |
| 3984-4318 | policy | per-family evaluators (`evaluateRunLabels`, `evaluateProtectedPaths`, `evaluateRunConfig`, `evaluateRiskyCommand`, `evaluateHostStrain`, `evaluateSkillAndToolAdvice`) |
| 4319-4610 | policy | entry points `evaluateCommand`, `evaluateEdit`, `evaluateRouting`, `usageLevel`, `throttleMode`, `evaluateSpawn` |
| 4614-4694 | harness | `nativeAsk`, `codexRules`, `opencodeAsks` (Codex execpolicy, opencode permission text); `previewCommand`/`withPreview` (blast-radius argv) |
| 4694-4848 | telemetry | `RULE_FAMILY`, `PROGRAM_FAMILY`, `cmdClass` (140 lines of lookup tables) |

`core/shell.mts` (827): one concern (the shell reader) but three layers inside it: scanner (heredocs, words, 74-420), wrapper option tables (426-600), payload extraction and `analyze`/`units` (604-827). `core/rules.mts` (737) is data, one concern; split only if the size ratchet demands it. `core/types.mts` (663) is one barrel for shell AST, rule data, otel, host and fact types. `core/registration.mts` (574): schema validation (`check*`), result-file template (`resultFile`), env checks (`runEnvErrors`), telemetry attrs (`sessionAttrs`). `core/otel.mts` (246) is I/O inside `core/`.

**`hooks/guard.mts` (1970 lines).** Entry, adapter, services and use-cases in one file:

| Lines | Concern |
|---|---|
| 124-277 | parse: Antigravity/VS Code task tool to shell command (`asTaskInput`, `taskCommand`), skill-read detection (`knownSkills`); harness tool-name knowledge |
| 304-453 | state: `sessionStore` (append-only session file) |
| 454-545 | I/O: `hostFacts` (statfs, loadavg), `pythonManager`, `run` (process runner) |
| 545-640 | format + telemetry: `crashResult`, `fire`, `note`, `preToolUse` result shaping |
| 656-712 | I/O: `existingDirs`, `protectFacts`, readers |
| 713-1140 | use-case `onShell`: 430 lines of unattended resolution, fact gathering (771-915, parallel budgets), `evaluateCommand`, telemetry emission, ask/deny/noAsk response shaping (1006-1090), pure-read allow, crash path |
| 1142-1265 | parse: `touchedFiles`, `realish`, `readingsOf` (read-hint detection) |
| 1266-1511 | use-cases `onEdit`, `onSpawn`, `onStale`, `inWorkTree` |
| 1512-1768 | dispatch `handleSessionStart/End/UserPromptSubmit/PreToolUse`, `handle` |
| 1770-1833 | harness: Codex (`CODEX_RULES`, `codexReviewer`, `tail`, `codexAsks`) |
| 1835-1970 | entry + harness: argv, stdin fail-closed, Antigravity output translation, `main` |

Layering defects: `stop.mts:45` imports `sessionStore` from the guard entry; `bridge.mts:17,22` (an adapter) imports both entries; `src/scripts/install.mts:25` (tooling) imports the entry for `CODEX_RULES`.

**`hooks/stop.mts` (1224).** Hashing/fingerprint (100), detached process (138), change set and green-state persistence (202-276), host strain (277), lock file (301), result-file reading and the gate with block counters in files (337-740: 400 lines), make-target resolution, eligibility, execution (761-932), reminder (933-983), `stopCheck` (984), entry with stdin and per-harness output shaping (1031-1219). The Antigravity/Codex output translation duplicates `guard.mts:1835-1970`.

Other `hooks/` files:

| File | Lines | Concerns mixed |
|---|---|---|
| `telemetry.mts` | 439 | harness naming, guard version read (fs), repo name (`execFile`), attribute building, scrubbing/hashing (pure), decision-file append (I/O), Antigravity transcript usage emission (harness) |
| `lifecycle.mts` | 446 | sweep spawner, git facts for the branch reminder, nudge files, agent-note queue (state) |
| `opencode.mts` | 413 | opencode host API types (14-168), permission merging, plugin mapping |
| `bridge.mts` | 385 | adapter importing both entries; in-process wiring |
| `registration.mts` | 327 | trust checks, session pin file, per-process cache |
| `checker.mts` | 331 | path vetting, child-process runner |
| `types.mts` | 274 | type-only, but imports `./checker` and `./registration` (types depend on implementation) |
| `stale.mts`, `awake.mts`, `lint.mts`, `stdin.mts`, `harnesses.mts`, `data.mts`, `run.mts`, `contract.mts`, `describe.mts`, `pi.mts` | 60-271 | each mostly one concern; fine once placed in the right layer |

Test files (move with the code they test): `engine.test.mts` 5186 (130 tests, flat `void test(...)`), `guard.test.mts` 3322 (91), `adapters.test.mts` 2524 (44), `session.test.mts` 2486 (76), `toggles.test.mts` 835, `telemetry.test.mts` 690, `registration.test.mts` x2 (657, 613), `stdin.test.mts` 600, `checker.test.mts` 534, `stack.test.mts` 532 (core) and 351 (hooks).

### 2.2 hud (hooks only; 6.3k lines incl. tests)

| File | Lines | Concerns mixed |
|---|---|---|
| `rewrite.mts` | 1164 | settings parse (25-122), glyph tables (123-199), markdown scan (200-253), seven entity transforms (secrets 275-296, urls 297-445, work items 446-523, paths 524-683, commits 684-733, times 734-810, statuses 811-945), cache (`createFacts`, 946-1018), **forge API client** (`fetchState`, 1023-1140: gh/glab/az argv and JSON), orchestration (`rewrite`, 1145). docs/hud.md calls it "pure"; `fetchState` runs through an injected runner, but belongs in an adapter. `isRecord` at 1019 is exported and reused. |
| `weather.mts` | 418 | name hides content: clocks and token/duration formatting (21, 228-241), glyph/battery (51-80), forge payload parsers (`githubPr`, `gitlabMr`, `azurePr`, `forgeOf`, 89-182), repo state (183), footer text (242), edit stat, sparkline and forecast math (331-418). Five authored `.mjs` files and `statusline.mts` import it. |
| `pi.mts` | 419 | pi adapter plus `readRepo` (git/gh I/O via `execFile`, 82-179), `rewriteMessage`, option parsing, pi API types (256+) |
| `statusline.mts` | 270 | ANSI painting and formatting (11-40, 146-230), `gitState` (`execFileSync`, 45), effort temp-file state (230), entry block (233) |
| `markup.mts` 368, `links.mts` 144, `types.mts` 143, `opencode-agents.mts` 92 | | single concern each (pure); `links.mts` imports `weather.mjs` for one glyph |

### 2.3 sounds (small; consistent shape is the only goal)

`alerts.mts` (251) pure policy and text: fine. `types.mts:2` imports `alerts` (types depend on policy). `codex.mts` (156) mixes env parsing (`parseAlertLevels`, 27-44), rollout-transcript parsing (`turnFacts`, 45-88), a data-dir fallback (146), `afplay` side effects and the stdin entry block (132-156). It also re-declares `isRecord` (21). `opencode.mts`, `pi.mts`, `play.mts` are single-concern adapters.

### 2.4 dev-tools

- `skills/host-hygiene/scripts/repo-sweep.mts` (1510): already sectioned by banner comments (process helpers 101, config 163, repo context 244, filesystem 322, secret scan 406, origin facts 458, content proof 642, classification 702, applying 1064, report 1270, run 1361, `main` 1462). Concerns mixed: git/gh/fs I/O, config parse (env), classification policy, destructive apply, report format, lock/stamp state. Classification functions call `git()` through `ctx` inline (e.g. `worktreeState` 729), so decision and fact gathering are intertwined; a pure split by section is safe, a facts/decision separation is a behaviour-adjacent redesign (open question 5). Tests spawn the script (`tests/repo-sweep.test.mjs:12`), so the split cannot break them. `NEVER_REGEN` is copied from guard (`repo-sweep.mts:724`).
- `stores.mts` 319 (store table, size/free-space probes, render): borderline, leave.
- `pi/subagent.mts` 286: agent frontmatter parse and discovery (`parseAgentFrontmatter`, `loadAgents`), argv/env building, process spawn (`run`), extension registration. Small; split into `agents`, `child`, entry for symmetry. Low priority.

## 3. Target structure

### 3.1 Layers and direction (one vocabulary for every plugin)

```
entrypoints (hooks/)      thin files at pinned paths: parse argv, call one adapter, exit
      ↓ imports
adapters/                 harness wire formats and host APIs: stdout JSON shapes, Codex/Antigravity/opencode/pi mapping, in-process bridge
      ↓
runtime/                  Node I/O and use-cases, harness-neutral:  handlers/ (use-cases)  →  services/ (fs, process, env, state, telemetry sink)
      ↓
core/                     pure: no node:fs/child_process/os/net/http, no process, no fetch; node:path only; facts only through injected runners
```

Imports go down only; `core` imports nothing from the layers above; tests sit beside the module they test and may import anything below their layer. guard uses all four layers. hud and sounds use `core/`, `adapters/`, `hooks/` (no runtime tier: their use-cases are small). dev-tools gets `lib/` (pure) plus I/O modules beside its entries (section 3.5).

Public surface of `core/` (what outside code may import): `engine.mjs`, `rules.mjs`, `registration.mjs`, `result.mjs`, `constants.mjs`, `types.mjs`, `host.mjs`, `docsonly.mjs`, `toggles.mjs`. Everything under `core/{shell,command,features,evaluate}/` is core-internal (enforced, section 5). `engine.mts` stays as a deliberate facade of about 100 lines (`export { evaluateCommand, ... } from "./evaluate/command.mjs"`): docs, `guard/hooks/mod.mjs`, `install.mts` and the contract kit all name `core/engine.mjs`.

### 3.2 guard

```
guard/
  core/
    engine.mts                    public facade only
    shell.mts                     facade of shell/ (keeps the documented name)
    shell/ scan.mts wrappers.mts payloads.mts analyze.mts          (827 lines in 4 files by the three layers above)
    command/ analysis.mts segments.mts paths.mts                   (63-215 | 399-724 | temp paths 725-776, expandPath)
    features/                                    one file per rule family = targets (parse) + facts (injected runner) + evaluate (policy)
      titles.mts risky.mts native-ask.mts preview.mts              (216-357 | 194-215,358-397,2749-2810,4076-4153 | 4614-4647 | 4648-4693)
      deletes.mts                                                  (removal/branch targets 664-724, worktree/branch/regen facts 777-1004,2398-2423,2632-2726, safe* 2707-2853)
      tags.mts remote-refs.mts                                     (1005-1129 | 1130-1431)
      push-scan.mts pr-batch.mts stack.mts lease-push.mts          (1432-1692 | 1693-1967 | 1968-2397 | 2424-2631)
      shell-edit.mts protected-paths.mts pure-read.mts            (2854-2941 | 2942-3349 | 3350-3410)
      gh-reader.mts label-guard.mts gh-obfuscation.mts            (plainGh/ghAction/opaque counts 3411-3620 | touchesApprovalLabel, ghBuildsLabelFlag, changesLabels | hidesGh, globMatches*, ghHidden, ghUnseen 3624-3760)
      unattended.mts                                               (unattendedSet 2727-2748)
    evaluate/ command.mts edit.mts routing.mts spawn.mts host.mts advice.mts   (evaluateCommand 4319 and the evaluate* orchestration 3984-4318, 4447-4610)
    telemetry-class.mts           cmdClass tables (4694-4848)
    rules.mts toggles.mts constants.mts result.mts docsonly.mts host.mts
    registration.mts              or registration/{schema,result-file,run-env}.mts if the ratchet requires
    types.mts                     barrel; optional split into types/{shell,rules,facts,host}.mts
  runtime/
    services/                     I/O primitives, no harness knowledge
      plugin-root.mts data-dir.mts (data.mts) session-store.mts stdin.mts process-runner.mts
      host-facts.mts repo-facts.mts (pythonManager, existingDirs, protectFacts)
      otel.mts (moved from core/) telemetry.mts (attrs, appendDecision, repoName) lifecycle/{sweep,reminder,notes}.mts
      stale.mts registration-loader.mts (hooks/registration.mts) checker.mts awake.mts lint.mts run-context.mts (hooks/run.mts) contract.mts describe.mts
    handlers/                     use-cases: Claude-shaped HookInput in, HandleResult out
      handle.mts on-shell.mts shell-facts.mts on-edit.mts on-spawn.mts on-stale.mts session-events.mts payload.mts (taskCommand, knownSkills, readingsOf)
      stop/ stop-check.mts result-gate.mts make-check.mts green-state.mts lock.mts reminder.mts fingerprint.mts
  adapters/
    command-hook.mts              argv + stdin fail-closed + output shaping, shared by guard and stop entries (today duplicated)
    antigravity.mts codex.mts     (Antigravity out translation; CODEX_RULES moves to core/constants, codexReviewer/codexAsks/tail here)
    bridge.mts opencode.mts opencode-types.mts pi.mts harnesses.mts antigravity-usage.mts (from telemetry.mts)
  hooks/                          pinned entries only
    guard.mts stop.mts lint.mts awake.mts mod.mjs (authored) opencode.mts pi.mts hooks.json
```

Pure telemetry helpers (`scrub`, `failedTarget`, `commandHash`) go to `core/telemetry-class.mts`'s neighbour `core/scrub.mts`; `harnessName`/`guardVersion`/`repoName` stay in `runtime/services/telemetry.mts`.

`payload.mts` placement note: it keeps harness tool-name knowledge (VS Code `run_in_terminal`, task tools, `apply_patch`) inside `runtime/handlers/` because `handle` takes a Claude-shaped payload with those variants today. A canonical-event layer (adapters map to `{kind, command, files}`) is the clean end state but changes behaviour-adjacent code; it is out of scope (open question 5).

### 3.3 hud

```
hud/
  core/
    format/ clock.mts tokens.mts battery.mts activity.mts footer.mts forecast.mts spark.mts     (weather.mts split by concern)
    forge/ payloads.mts (githubPr, gitlabMr, azurePr, forgeOf, repoState) links.mts (links.mts) 
    rewrite/ settings.mts glyphs.mts scan.mts secrets.mts urls.mts work-items.mts paths.mts commits.mts times.mts statuses.mts facts.mts rewrite.mts
    markup.mts opencode-agents.mts types.mts ansi.mts (from statusline: rgb, paint, tone) statusline-format.mts (remaining, elapsed, modelName, subagentRows)
  adapters/
    forge-state.mts (fetchState from rewrite.mts) repo-facts.mts (readRepo from pi.mts, gitState from statusline.mts) effort-file.mts
    claude-statusline.mts pi.mts
  hooks/    mod.mjs agents.mjs context.mjs footer.mjs tools.mjs pi-entry.mjs opencode-tui.mjs (authored, pinned) statusline.mts (thin entry) hooks.json
```

Authored importers to update in the same PR as the module they import: `mod.mjs` (`links`, `markup`, `rewrite`, `weather`), `context.mjs`, `footer.mjs`, `agents.mjs`, `tools.mjs` (all `./weather.mjs`), `pi-entry.mjs` (`./pi.mjs`), `opencode-tui.mjs` (`./opencode-agents.mjs`). `plugins/hud/tests/mod.test.ts` (`claude plugin test`) must stay green.

### 3.4 sounds

`core/alerts.mts` (unchanged content); `adapters/{codex-transcript.mts (turnFacts), codex.mts (stop handler, parseAlertLevels, data dir), opencode.mts, pi.mts, play.mts}`; `hooks/{codex.mts, opencode.mts, pi.mts}` thin entries (`codex.mts` gains the stdin block from `codex.mts:132`), `hooks/mod.mjs` authored. Types: Codex/opencode/pi host types go to `adapters/types.mts`; `AlertLevels` goes to `core`, fixing `types.mts:2` (type depending on policy).

### 3.5 dev-tools

- `skills/host-hygiene/scripts/repo-sweep.mjs` stays the entry (SKILL.md, `sweep-stale.sh`, `lifecycle.mts` name it). Modules go to `scripts/sweep/`: `config.mts`, `process.mts`, `git.mts`, `fs.mts`, `scan.mts`, `origin.mts`, `content-proof.mts`, `classify.mts` (+ `classify-remote.mts`), `apply.mts`, `report.mts`, `lock.mts`, `main.mts`. The banner-comment sections are already the seams. `stores.mts`, `memory-lint.mts`, `types.mts`, `constants.mts` stay.
- `pi/subagent.mjs` stays the entry; `agents.mts` (parse and `loadAgents`), `child.mts` (`piArgs`, `childEnv`, `run`), `subagent.mts` (registration).

### 3.6 What is shared today, what is duplicated

| Item | Where | Plan |
|---|---|---|
| `isRecord` | `guard/hooks/types.mts:58`, `hud/hooks/rewrite.mts:1019`, `sounds/hooks/codex.mts:21`, `repo-sweep.mts:122`, `core/registration.mts` (`isObj`) | duplicate (one line each); within a plugin one definition in `core/` |
| `NEVER_REGEN` | `core/engine.mts:2659`, `repo-sweep.mts:724` ("copied") | stays duplicated (different plugins); a sync test reads both and asserts equal |
| process runner over `execFile` | `guard/guard.mts:495` (`run`), `lifecycle.mts`, `hud/pi.mts:82`, `repo-sweep.mts:109`, `dev-tools/pi/subagent.mts:161` | one per plugin in its I/O layer; no cross-plugin sharing |
| plugin data dir fallback | `guard/hooks/data.mts:18` (`guard-plugin-<uid>`), `sounds/hooks/codex.mts:146`, `hud/statusline.mts:231` | one function per plugin |
| harness detection from env | `guard/hooks/harnesses.mts`, `hud/hooks/pi.mts:219` | guard only; hud keeps its one `PI_CODING_AGENT_DIR` read |
| plugin-root path arithmetic | seven sites listed in section 1 | one `pluginRoot()` per plugin |
| `CODEX_RULES` name | `guard.mts:1770`, read by `install.mts` | move to `core/constants.mts` |

## 4. Sequence

Rules for every step: behaviour-preserving; one PR; existing tests must pass **unchanged in their assertions** (imports may move); `make build` output committed and `make check` green; docs that name moved paths updated in the same PR (docs-sync: `docs/guard.md` Architecture table, `docs/hud.md` Architecture table, `docs/sounds.md`, `docs/compatibility.md`, AGENTS.md lines 134, 136, README plugin tables; `grep -rnE "(core|hooks)/<moved>\.mjs" docs AGENTS.md README.md plugins/*/README.md` must come back clean); per-plugin e2e (`make e2e`) on any step that touches an entry or adapter.

**Test policy.** A split of code does not touch its test files: the tests keep importing the old path through a temporary re-export left at the old module, which proves the move changed no behaviour. The closing PR of each lane then splits the test files by subject (test titles group cleanly), repoints imports and deletes the temporary re-exports. `core/engine.mts` is the one permanent facade (section 3.1). Open question 7 asks whether to move tests with code instead.

### Steps

| Step | Content | Files touched | Verified by | Size |
|---|---|---|---|---|
| **P0** Enforcement scaffold | Layer rules, purity rules, size ratchet, recursive test discovery, entry-pin check (section 5). Current violations recorded as listed exceptions / bulk suppressions. | `src/eslint.config.mts`, `eslint-suppressions.json`, `Makefile`, `package.json` (+ devDep per open question 1), `src/scripts/validate.mts`, `docs/` | `make check`; the new rules fire on a deliberate violation (one test per rule) | small |
| **G1** Guard boundary fixes | `pluginRoot()` helper replacing the seven location-relative computations; `CODEX_RULES` to `core/constants.mts` (fix `install.mts:25`); `core/otel.mts` + `otel.test.mts` to `runtime/services/otel.mts` (fix `hooks/mod.mjs` import); `hooks/types.mts` stops importing implementation modules. Creates the directory skeleton (`runtime/`, `adapters/`). | `guard/core/{otel,constants}`, `guard/hooks/{stale,telemetry,contract,describe,guard,checker,mod.mjs,types}`, `src/scripts/install.mts` | adapters/telemetry/otel/stale/contract tests, `make e2e` | small |
| **G2a** engine: command view | `shell/*`, `command/*`, `features/{titles,risky,native-ask,preview}`, `telemetry-class`, `scrub` cut from `engine.mts` and `shell.mts`; `engine.mts` re-exports. | `core/engine.mts`, `core/shell.mts`, new modules | `engine.test`, `corpus.test`, `shell.test`, `stack.test` unchanged | ~1.4k lines moved |
| **G2b** engine: delete/ref/push families | `deletes`, `tags`, `remote-refs`, `push-scan`, `pr-batch`, `stack`, `lease-push` | `core/engine.mts`, new modules | same suite, `stack.test` | ~1.9k lines |
| **G2c** engine: edits, gh, evaluators | `shell-edit`, `protected-paths`, `pure-read`, `gh-reader`, `label-guard`, `gh-obfuscation`, `unattended`, `evaluate/*`; `engine.mts` shrinks to the facade | `core/engine.mts`, new modules | same suite; `corpus.test` is the behavioural proof | ~1.5k lines |
| **G2d** engine tests | Split `engine.test.mts` (5186) by module; repoint imports; remove temporary re-exports. `corpus.test` stays. | `core/*.test.mts` only | test count equal before/after (`node --test` totals) | test-only |
| **G3** runtime services | From `guard.mts`/`telemetry.mts`/`lifecycle.mts`: `session-store`, `host-facts`, `repo-facts`, `process-runner`, `payload`, `telemetry` split, `lifecycle/*`; move `stale`, `data`, `stdin`, `checker`, `registration`, `run`, `awake`, `lint`, `contract`, `describe` into `runtime/services/`. Fixes `stop.mts:45` (import from `session-store`). | `guard/hooks/*`, `guard/runtime/services/*` | adapters/session/guard/stdin/lifecycle/telemetry/registration/checker tests | ~1.5k lines moved + renames |
| **G4** guard handlers | `onShell` into `shell-facts.mts` (771-915) and `on-shell.mts` (response shaping 1006-1140); `on-edit`, `on-spawn`, `on-stale`, `session-events`, `handle` | `guard.mts` only (+ new) | `guard.test`, `session.test`, `adapters.test`, `toggles.test`, e2e | ~1.4k lines |
| **G5** stop | `stop.mts` into `runtime/handlers/stop/*` | `stop.mts` only (+ new) | `session.test` (stop sections), `checker.test`, `win32.test`; **Windows CI leg** | ~1.0k lines |
| **G6** adapters and entries | `adapters/command-hook.mts` (shared argv/stdin/output; removes the Antigravity duplication), `antigravity`, `codex`, `bridge`, `opencode` (+ types), `pi`, `harnesses`, `antigravity-usage`; `guard.mts`/`stop.mts`/`opencode.mts`/`pi.mts` become thin entries; the `bridge` stops importing entries | `guard/hooks/*`, `adapters/*` | `adapters.test`, `stdin.test`, `make e2e` (Codex, opencode, pi), Antigravity cases in `session.test` | ~1.2k lines |
| **G7** guard tests and docs | Split `guard.test` (3322), `adapters.test` (2524), `session.test` (2486) by subject next to the module; fix `ci.yml` Windows steps (paths, patterns, counts); remove temporary re-exports; `docs/guard.md` Architecture table, AGENTS.md | `guard/**/*.test.mts`, `.github/workflows/ci.yml`, docs | per-file test counts preserved; Windows leg counts (26, 30+, 2) unchanged | test-only + docs |
| **H1** hud rewrite | `rewrite.mts` into `core/rewrite/*`, `adapters/forge-state.mts`; `isRecord` local; authored `mod.mjs` import updated | `hud/hooks/{rewrite,mod.mjs}` + `rewrite.test.mts` | `rewrite.test`, `markup.test`, `links.test`, `plugins/hud/tests/mod.test.ts` | ~1.2k lines |
| **H2** hud display | `weather.mts` into `core/format/*`, `core/forge/*`; `links.mts` stops importing `weather`; authored `agents/context/footer/tools/mod.mjs` imports | `hud/hooks/{weather,links}` + 5 authored files | `weather.test`, `links.test`, mod tests | ~0.5k lines |
| **H3** hud adapters | `pi.mts` (`readRepo` out), `statusline.mts` (entry block out, `gitState` and effort file to `adapters/`), `opencode-agents` to `core/`; `pi-entry.mjs`, `opencode-tui.mjs` imports | `hud/hooks/{pi,statusline,opencode-agents}` + 2 authored | `pi.test`, `opencode-agents.test`, e2e (pi) | ~0.7k lines |
| **K1** sounds | Layout of 3.4; entry block out of `codex.mts`; `isRecord` local | `sounds/hooks/*` | `alerts`, `opencode`, `codex` tests, e2e | small |
| **D1** repo-sweep | 3.5 split; entry stays | `host-hygiene/scripts/repo-sweep.mts` only (+ `scripts/sweep/*`) | `tests/repo-sweep.test.mjs` (black box, Windows count 23), `tests/repo-sweep-stores.test.mjs`, `host-hygiene` shell tests | ~1.5k lines |
| **D2** pi subagent | 3.5 split; `parity.mts:11` imports `loadAgents` from `agents.mjs`; `NEVER_REGEN` sync test (needs G2) | `dev-tools/pi/*`, `src/scripts/parity.mts` | `subagent.test`, `ask-question.test`, `parity.test` | small |
| **F** Close-out | Remove suppressions that no longer apply; tighten the ratchet to the final sizes; version bumps (open question 4); AGENTS.md layout and "core stays pure" sentence updated to the new tiers | config, docs, manifests | `make check`, `make validate`, `make e2e` | small |

### Order and parallelism

```
P0 ──► G1 ──► G2a ──► G2b ──► G2c ──► G2d ─────────────────────┐
              │                                                 │
              └────► G3 ──► G4 ──┐                              ├─► G7 ─► F
                           G3 ──► G5 ──┤  (G4 ∥ G5 after G3)    │
                                       └──► G6 ─────────────────┘
P0 ──► H1 ─► H2 ─► H3      (H1 ∥ H2 only if mod.mjs's import line is rebased; else a stack)
P0 ──► K1
P0 ──► D1 ;  D2 (after G2 for the NEVER_REGEN sync test; otherwise free)
```

- **Stack (shared files):** G2a→G2b→G2c all cut `core/engine.mts`; G3→G4 both cut `guard.mts`; G6 needs G4 and G5 (it cuts the `main` of both entries); H1→H2→H3 share `mod.mjs`/`rewrite.mts`/`weather.mts` imports.
- **File-disjoint, parallel workers:** lanes G, H, K, D touch different plugin dirs and run concurrently after P0. Inside lane G: G2d (core tests) is disjoint from G3/G4/G5; G5 (`stop.mts`) is disjoint from G4 (`guard.mts`) once G3 has moved `sessionStore`; G3's `telemetry.mts`/`lifecycle.mts` slice is disjoint from its `guard.mts` slice (two workers, one PR, or two PRs on the same base). K1, D1 and H1 are fully independent of lane G.
- G1 and P0 are prerequisites for all else in their lane; no PR other than P0 touches `Makefile`/`ci.yml` before G7 except where a PR moves a CI-named test (none until G7 by the test policy).

### Risks

1. **Test files of 2.5-5k lines** must be split by hand-reviewed subject groups; mitigated by the test policy above, test counts checked before/after, and the CI Windows counts (`# tests 26`, `>= 30`, `# tests 2`, `# tests 23`).
2. **Silent test loss** from non-recursive globs: P0 makes discovery recursive and the architecture check asserts every `*.test.mjs` under `plugins/` is in the `make test` set.
3. **Generated `.mjs` sync:** each PR runs `make build` and commits emitted files; `make validate` fails on drift. Moves delete old emitted `.mjs` files; `make clean`/`build` must leave no orphans (check `git status` after build).
4. **Version bumps:** installed caches only update on a version change, and two open PRs must not bump a plugin to the same number (AGENTS.md "Parallel PRs"). Refactor PRs change no behaviour, so they carry no bump; one patch bump per plugin in step F (open question 4).
5. **Authored JS importers** (`mod.mjs` family, `pi-entry.mjs`, `opencode-tui.mjs`, `install.mts`, `parity.mts`) are not covered by `tsc` or ESLint; a missed import fails at runtime. Each step lists them; `plugins/*/tests/mod.test.ts` and `make e2e` catch the common ones.
6. **Path-relative code** (section 1) is handled by G1 before any move.
7. **opencode loads every exported function of its plugin file as a plugin** (header comment of `sounds/hooks/opencode.mts`); thin entries must export exactly what the old files exported at runtime (check `export` lists in G6, K1).
8. **Windows and macOS legs** (cross-OS e2e, Windows scripts job) are the only verification for Windows path and process code moved in G3 and G5; budget a CI iteration.
9. **Concurrent guard work:** remote branches `feat/guard-{decouple,describe,digest,events,rename,rules}` still exist on origin (decouple landed in #434; the others look like merged units). Lane G rewrites most guard source files, so any other open guard change conflicts heavily. Confirm none is live before G1 (open question 9).
10. **Out-of-repo importers** of guard internals (the plugin's exports such as `handle`, `taskCommand`, `knownSkills`, `sessionStore` are exported today) would break on removal of temporary re-exports in G7.

## 5. Enforcement

Principle (architecture-fitness): a failing check in `make check`, never a sentence in a doc. Everything runs in `make lint` (ESLint) so humans, CI and agents hit the same wall; a rule's message states the fix and where it lives. Existing violations enter as listed exceptions or bulk suppressions that may only shrink.

| Rule | Mechanism | Today's violations (recorded in P0, removed by the named step) |
|---|---|---|
| No import between plugins: `src/plugins/<a>/**` never imports `src/plugins/<b>/**` | `import-x/no-restricted-paths` zones (per the skill) | none (the only cross-plugin knowledge is a path string in `lifecycle.mts`, listed as a documented contract) |
| Layer direction in guard: `core` ← `runtime/services` ← `runtime/handlers` ← `adapters` ← `hooks`; same shape for hud (`core` ← `adapters` ← `hooks`) and sounds | `import-x/no-restricted-paths` zones | `stop.mts→guard.mts`, `bridge.mts→guard.mts, stop.mts`, `types.mts→checker/registration` (G3, G6) |
| `core/` is pure: no `node:fs`, `node:fs/promises`, `node:child_process`, `node:os`, `node:net`, `node:http(s)`, `node:worker_threads`; no `process`, `fetch` | ESLint core `no-restricted-imports` + `no-restricted-globals` (the skill's "chokepoint" tool) | `core/otel.mts` (G1) |
| Outside code uses only core's public files; core-internal dirs (`shell/ command/ features/ evaluate/`) are importable from `core/` only | `import-x/no-restricted-paths` zone | none after G2 (before it, `engine.mts` is the only entry) |
| Scripts and tests import plugin runtime only through public files, never an entry | zone from `src/scripts`, `src/tests` to `*/hooks/**` entries | `install.mts:25` (G1) |
| Entry-only code: `process.argv`, `process.exit`, `import.meta.url === argv[1]` blocks only in files under `hooks/` and the listed dev-tools entries | `no-restricted-syntax` selectors with an `ignores`/`files` override for entries | the eight blocks in section 1 (G3-G6, H3, K1, D1) |
| File size ratchet: `max-lines` 500 for source, 1200 for tests, comments and blanks skipped | ESLint `max-lines` + `eslint --suppress-rule max-lines` bulk suppressions (`eslint-suppressions.json`, `eslint --prune-suppressions` as steps land); `linterOptions.reportUnusedDisableDirectives: "error"`, no inline disables for these rules | today: 9 source files over 500 (engine, guard, repo-sweep, stop, rewrite, shell, rules, types, registration) and 4 test files over 1200 (engine, guard, adapters, session); each step removes its entries, F tightens |
| Entry pins exist and resolve | check in `src/scripts/validate.mts`: every `.mjs` referenced by `hooks.json`, `codex-only.json`, `package.json` `pi.extensions` and the `install.mts` stub strings exists after build | none (guards G6/H3/K1 against moving an entry) |
| Test discovery is recursive and complete | Makefile uses a recursive wildcard (`rwildcard`, GNU make 3.81 compatible) for `plugins/**/*.test.mjs` and `tests/**`; check in `validate.mts` that every `*.test.mjs` is in that set | P0 |
| Copied constants stay equal (`NEVER_REGEN`) | node test reading both sources | D2 |

Graph rules (cycles) are not enforced in the first cut: the layer zones already forbid the cycles that exist today, and `dependency-cruiser` is an additional dependency (open question 1). `knip` is installed but unconfigured; after the splits it would flag exports used only by tests, so leave it for a later pass.

Gap to state plainly: authored `.mjs` files (`hud/hooks/{mod,agents,context,footer,tools,pi-entry,opencode-tui}.mjs`, `guard/hooks/mod.mjs`, `sounds/hooks/mod.mjs`) are ignored by ESLint, so none of the rules above see them; their imports are covered only by `claude plugin test` and e2e (open question 8).

## 6. Open questions (user's decisions)

1. **Enforcement tooling and a new dependency.** The skill picks `eslint-plugin-import-x` (`no-restricted-paths`) for layer direction, ESLint core for chokepoints, `dependency-cruiser` for cycles. None of the first and last is installed. Options: (a) add `eslint-plugin-import-x` only; (b) add both; (c) zero dependencies: ESLint core `no-restricted-imports` path patterns plus a small node test, weaker because patterns match specifier strings, not resolved files. Recommend (a): resolved-path zones, one devDependency, no second boundary tool.
2. **Layout moves inside installed plugins.** Entry paths stay; the other modules move to new `runtime/` and `adapters/` directories (guard) and `core/`/`adapters/` (hud, sounds), which changes the installed file layout and the Architecture tables. Recommend yes (internals are not contract). Needs your confirmation that nothing outside this repo imports guard or hud internals (runners using `contract-test`, the dotfiles repo).
3. **Cross-plugin sharing.** Recommend duplication of the few one-liners (section 3.6) with a sync test, because plugins install alone. The alternative is a `src/shared/` vendored into each plugin by a bundler (esbuild), which adds a dependency and changes the emit model (`tsc` mirror of paths). Not recommended for about five small duplicates.
4. **Versioning and release.** Recommend no bump per refactor PR and one patch bump per plugin (guard, hud, sounds, dev-tools) in the closing PR, so users receive the change once. Alternative: no bump at all (installed caches never see the refactor until the next behaviour change).
5. **How deep to go.** This plan only moves code. Two deeper separations are left out: a canonical-event layer so `handle` stops knowing VS Code/Copilot tool names (`guard.mts` 124-277, 1142-1265), and splitting repo-sweep's classifiers into fact gathering plus pure decision (`repo-sweep.mts` 702-1062). Both are behaviour-adjacent; do them later with your approval, or not at all.
6. **`core/engine.mts` as a permanent facade.** Recommend keeping it (named in docs, `guard/hooks/mod.mjs`, `install.mts`, the kit), listing the public API in one place. The repo's clean-cutover rule would otherwise push every caller to deep imports.
7. **Test policy.** Recommend: code moves with tests untouched (temporary re-exports), tests split in the lane's closing PR. Alternative: move tests with code in every step (no temporary re-exports, much larger diffs, harder to prove behaviour is unchanged).
8. **Authored mod files.** Migrate `hud/guard/sounds` `mod.mjs` and friends to `.mts` so the rules reach them? They import `claude-code` (a runtime-provided module) and carry the "keep functions that take `$` top-level" constraint (AGENTS.md); migration needs type stubs and is its own project. Recommend leaving them authored.
9. **Timing.** Lane G rewrites most guard files. Confirm no other guard change is open or planned, or accept freezing guard source until G7 lands. Hud, sounds and dev-tools lanes have no such constraint.
10. **Ratchet numbers.** Proposed 500 lines per source file and 1200 per test file. Change them if you prefer other limits.

## 7. Assumptions

- Attended plan-only run: nothing was built, run or committed; the document is the only change and sits uncommitted in its worktree.
- Line numbers and file sizes come from `85fdd34c` (the worktree base), which already contains the guard-decouple work; they are anchors for the worker briefs, not a contract.
- `core/` counts `node:path` and `node:crypto` as pure (no I/O); `Date.now` is allowed (the protected-path time limit uses it).
- Behaviour preservation is judged by the existing suites (`engine`, `corpus`, `guard`, `adapters`, `session`, `stop`, `rewrite`, `weather`, repo-sweep) plus `make e2e`; no new behavioural tests are written except the enforcement checks and the `NEVER_REGEN` sync test.
- Worker split: one worker per step in the table; steps marked parallel run in one batch; every brief names its base branch (the previous layer for a stack) and the checks to run.

## 8. Implementation notes (what differs from the plan)

- Decisions applied: `eslint-plugin-import-x` only (1); small duplicates accepted (3); no per-PR version bumps, one patch bump per plugin at the end (4); no deeper separations (5); `engine.mts` stays the facade (6); tests untouched while code moves, then split (7); authored mods left alone (8); ratchet 500/1200 (10).
- One PR per lane, all stacked on the enforcement PR: P0, guard (G1 to G7), hud (H1 to H3), sounds (K1), dev-tools (D1, D2).
- Tool: a throwaway TypeScript-compiler script moved declarations by line range and recomputed imports, so each split is a pure move; it is not kept in the repo.
- `runtime/services/harnesses.mts` (host identity from env and argv) lives in services, not adapters, because telemetry and the stop handler use it and services may not import adapters. Its argv and env are now arguments; the entries pass `process.argv` and `process.env`.
- `onShell` stays one 430-line function in `runtime/handlers/on-shell.mts` (under the ratchet); splitting a function body is a redesign, not a move. `main` of `guard.mts` and `run` of `stop.mts` stay in their entries (about 120 and 190 lines) instead of a shared `adapters/command-hook.mts`.
- `checker-run.mjs` is a child-process script, so it is exempt from the argv rule like an entry.
- The engine tests split by the first engine symbol each test uses (`engine-<module>.test.mts`, with `engine-misc` for the rest and numbered parts for the largest); the guard hook tests (`guard-*`, `stop-*`, `adapters-*`) the same way, kept in `hooks/` because they spawn the entries.
- Environment baseline, not caused by this work: `plugins/hud` `pi.test` "message_end rewrites the reply..." fails on `main`; `make e2e` fails for Copilot and opencode on `main` in this environment (CLI versions), Codex and pi pass.
