# hud

Heads-up display: what the session costs and where the work stands, drawn by a Claude Code mod and by a status-line script both CLIs run. Guardrails are [guard](guard.md); toasts and sounds are [sounds](sounds.md).

## Architecture

| Path | Role |
|---|---|
| `hooks/mod.mjs` | Claude Code mod (`modules` in `hooks.json`, ignored by Copilot CLI and VS Code): the token-weather band above the prompt, the `/weather` pane, the PR and CI strip and the spinner that names the running tool. `types/index.d.ts` declares its `$.state`. |
| `hooks/footer.mjs`, `tools.mjs`, `agents.mjs`, `context.mjs` | The turn footer, tool rows and spinner, subagent tracker and `/ctx` pane. A module registers one hook per event without a matcher, and each file declares the atoms it reads, so `mod.mjs` holds the shared `session.start` and `turn.complete` hooks that write them. |
| `core/rewrite/*.mjs` | The reply rewrites, pure, one module per transform (`masking`, `urls`, `work-items`, `paths`, `commits`, `times`, `statuses`), the `settings`, `glyphs`, the cached lookups (`facts.mjs`, `createFacts`) and `rewrite.mjs` that runs them in order; shared by the mod and pi; node tests in `rewrite.test.mjs`. `adapters/forge-state.mjs` is the forge state reader (`fetchState`: `gh`, `glab`, `az` through an injected runner). |
| `core/markup.mjs` | Marked spans inside the reply's markdown and the Claude Code tree that draws them in colour (`toTree`); node tests in `markup.test.mjs`. |
| `core/forge/links.mjs`, `core/forge/payloads.mjs` | `links.mjs`: pure parser and linker for work-item references (`linkify`, `repoOf`, `pickRemote`, `target`), used by the rewrites. `payloads.mjs`: the PR and MR payload readers (`githubPr`, `gitlabMr`, `azurePr`, `forgeOf`, `repoState`). Node tests in `links.test.mjs`. |
| `adapters/pi.mjs`, `hooks/pi-entry.mjs` | pi extension: the reply rewrites and the reference rule (`adapters/repo-facts.mjs` reads the repo with `git` and `gh`); no footer, pi draws its own. `pi-entry.mjs` is what `package.json` loads; it adds pi-tui's OSC 8 detection, which only a static import inside pi resolves, so node tests take `adapters/pi.mjs`. |
| `hooks/opencode-tui.mjs`, `core/opencode-agents.mjs` | opencode TUI plugin (listed in `tui.json` by `scripts/install.mjs`): each running subagent beside the prompt. `opencode-tui.mjs` registers the `session_prompt_right` slot and builds its text with `@opentui/solid` (`createElement`, `insert`) and a `solid-js` signal, which opencode resolves to its own copies, so no JSX or build; `opencode-agents.mjs` is the pure event reducer, node tests in `opencode-agents.test.mjs`. |
| `core/format/display.mjs`, `core/format/forecast.mjs` | Pure display logic: glyphs (`ICON`), battery, token and duration text, activity labels, footer text (`display`); sparkline cells and the forecast (`forecast`); shared with `statusline.mjs`; node tests in `format.test.mjs`. |
| `hooks/statusline.mjs`, `core/statusline.mjs` | Claude Code's status line (`statusLine.command`; `statusline.mjs` is the entry and `core/statusline.mjs` draws the lines, `adapters/git-state.mjs` reads the branch), from the status JSON piped on stdin: the `claude` argument draws its two lines (session, model and effort, context, 5h and 7d battery with reset, cost; path, git branch); the `subagent` argument draws Claude Code's agent-panel rows (`subagentStatusLine.command`): the default `name  label  time · ↓ tokens` with each subagent's model and effort put before the time (an unset effort shows the one it runs at: `CLAUDE_CODE_EFFORT_LEVEL` when set, else the session's, which the `claude` line saves per session in the temp directory). |
| `core/look/*.mjs` | The look's shared contract and glyphs: `types` (`Tone` theme keys, `Span`, `Line`, `ToolCall`, `Described`), `text` (width, cut, rows) and `glyphs` (the `toolGlyphs` sets). Pure; each feature has its own `settings` reader beside it. |
| `core/cards/*.mjs`, `hooks/cards.mjs` | Tool cards: the frame (`card`, `frame`, `collapse`), the generic header for any tool, and the hook that draws them on `ToolUse` and `ToolResult`, with a 1 s redraw while a tool runs. |
| `core/detail/*.mjs`, `hooks/tool-detail.mjs`, `hooks/detail-level.mjs`, `hooks/view-mode.mjs` | Tool detail: the `toolDetail` level (and whether cards draw at it), the concise one-row-per-call line, the hook with the `/tools` command, the level both it and the cards read (the session override, else the setting), the focus view read from `viewMode`, and OMP's focus summary line (`focus`). |
| `adapters/omp-focus.mjs` | OMP's focus view: the transcript presenter, the per-call state it answers from and `/focus` ([OMP](#omp)). |
| `adapters/omp-links.mjs`, `core/links/clickable.mjs` | OMP's clickable web links: the claimed `hud-open` scheme, the `link_activate` handler and its opener (adapter); URL validation and the Markdown rewrite (core) ([OMP](#omp)). |
| `core/headers/*.mjs` | Per-tool headers: title, stats and body for each built-in tool (`describe`); null for any other, which gets the generic one. |
| `core/diff/*.mjs` | Diff gutter rows from an edit's hunks, with word changes marked. |
| `core/markdown/*.mjs` | Markdown rows for headings, lists, quotes, rules and paragraphs; the markdown hook in `hooks/markdown.mjs` uses them. |
| `core/code/*.mjs`, `hooks/code-frame.mjs` | The hairline above and below fenced code, and the `CodeBlock` hook that draws it. |
| `core/notice/*.mjs`, `hooks/notices.mjs` | The tone of a notice under the logo, and the `InfoNotice` hook. |
| `core/spinner/settings.mjs` | The `spinner` setting (`tool` or `native`); the spinner itself stays in `hooks/tools.mjs`. |

## Decisions

- **One style.** Every part of the status line and the band is `[icon value]`: one Nerd Font icon from `ICON` in `core/format/display.mjs` (each checked present in JetBrainsMono Nerd Font), dim brackets, the value coloured by state, one space between parts.
- **What goes where.** The status line holds session-long facts (session, model, context %, limits, cost, where). The band, indented one column like the status line, holds what changes fast: last turn's cache hit rate, the prompt-cache TTL countdown, a sparkline of the last 8 turns, the PR with its passed checks, unpushed work and uncommitted changes. The context's weather glyph (sunny to storm as it fills) sits beside `ctx:N%` in the status line, so each icon in the band belongs to the part it sits in. The pane holds detail. The spinner holds nothing but the running tool.
- **The band.** It calls `await next(e)` and draws its line under whatever plugins beneath drew (next-steps and the like), never in their place. Every part sits in brackets (`[ 90%] [ 5:00]`) like the oh-my-posh prompt and the status line. It counts main-loop turns only, suppresses `cache cold` on the first turn (which always writes the cache), forgets the last turn on `/clear`, and counts the prompt-cache TTL (`promptCacheTtl`, `5m` when unset) down from the end of the last turn, redrawing once a second.
- **PR and CI strip.** The forge comes from the `origin` remote: GitHub `gh pr view --json number,url,state,statusCheckRollup`; GitLab `glab mr view --output json` (its head pipeline is the one check); Azure DevOps `az repos pr list --source-branch <branch> --status all --top 1` then `az repos pr policy list --id <n>` (each policy evaluation is a check). Each reader is normalised to number, URL, state and checks. GitLab and Azure are unit-tested against the documented JSON only (no `glab` or `az` on the personal machine). The rest of the strip: `git rev-list --left-right --count @{u}...HEAD`, `git diff --shortstat HEAD` and `git status --porcelain`, at session start, after each main-loop turn and every minute; either part is left out where `gh` or an upstream is missing.
- **Limit forecast.** The pace of each window over the turns since its last reset (a drop in its percent), projected to 100%; shown only when that comes before the window resets.
- **Turn footer.** A footer carries no turn id, so it matches the latest main-loop turn of the same duration; the cost is the session cost's growth over the turn.
- **Tool rows.** The engine's row is kept and wrapped: an icon coloured by outcome before it, the edit size and the call time (from the `tool.call` hook, by `tool_use_id`) after it.
- **Subagents.** `agent.spawn` records each one, its `turn.complete` closes it; `/subagents` and `/ctx` are named so they do not shadow the built-in `/agents` and `/context`.
- **Clickable PR.** The PR number is a `Link` to its URL; a click opens it where the terminal supports links.
- **Reply rewrites.** One pipeline (`core/rewrite/rewrite.mjs`) rewrites the agent's reply so it is quicker to scan: links, short paths, commits, work-item states, pass/fail, masked secrets, short URLs and times, each with its own glyph and colour and each a setting. Details, settings and the runbook: [Reply rewrites](#reply-rewrites).
- **Spinner.** A `tool.call` hook records the running tool; the `Spinner` hook draws its icon and verb (` Running`, ` Searching`, ` Editing`, ` Reading`, ` Browsing`, ` Delegating`, ` Calling`) as the `message`, else the engine's own word.
- **Status line in Node, not bash.** One tested script for both CLIs, on every OS.
- **Copilot CLI and VS Code.** No mods API, so no band, pane or spinner ([#47](https://github.com/giocaizzi/harness/issues/47)), and no status line: Copilot CLI's own status line already shows the context and usage a hud line would repeat, and VS Code has no status-line hook.
- **pi.** `adapters/pi.mjs` (loaded through `hooks/pi-entry.mjs`) adds no footer: pi's own footer already shows the context, model and repository state, and a hud line would repeat it. It reads the repository (`git`, `gh`) at session start and after each run, for the reference rule and the reply rewrites; no band, pane, spinner or limit forecast (pi exposes no plan windows).
- **Codex.** No mods API and no status-line command, so `hud` does nothing there. Codex's `tui.status_line` takes built-in item ids only; its `SubagentStart` hook carries `agent_type` and a `model` slug (not documented as the subagent's or the parent's; no effort), but its only visible output is a `systemMessage` warning line in the transcript, so hud adds none ([#219](https://github.com/giocaizzi/harness/issues/219)).
- **opencode.** No mods API and no status-line command; a TUI plugin (`hooks/opencode-tui.mjs`, opencode 1.19's `@opencode-ai/plugin/tui` API, undocumented but typed) draws each running subagent beside the prompt as `[ scout · <model> · <variant>]` ([#68](https://github.com/giocaizzi/harness/issues/68), [#219](https://github.com/giocaizzi/harness/issues/219)). A `task` call runs its subagent as a child session: `session.created` names its parent and agent, each assistant `message.updated` its `modelID` and `variant` (the effort: the variant of the prompt, which the child inherits; none when no variant is chosen), `session.status` whether it is busy. The plugin is listed in `tui.json`, not in `plugins/`, since opencode loads that folder as server plugins. No band, pane, PR strip or status line yet ([#68](https://github.com/giocaizzi/harness/issues/68)).
- **OMP.** `adapters/omp.mjs`, loaded through the host wrapper `hooks/omp-entry.mjs` (which gives it OMP's agent directory from `getAgentDir`, as `pi-entry.mjs` does for pi), adds no status line: OMP's native statusline owns the context, model and repository segments and hud sets no `setStatus` key, so nothing is duplicated; configure that line in OMP's own settings. It reads the repository with the same readers as pi's on session start and after a terminal agent end, for the reference rule and the reply rewrites. The reply rewrites are an assistant-text renderer (`registerAssistantTextRenderer`), synchronous and **display only**: stored messages and the provider context keep the original text, lookups happen outside the render, and nothing is rewritten in OMP's persisted or provider content. It runs in the interactive UI only and needs OMP's `extensionRenderers.assistantText` feature enabled. hud applies no terminal gate: it returns Markdown, links included, and OMP's own renderer turns links into hyperlinks per its `tui.hyperlinks` and `tui.showLinkUrl` settings, except the web links the same renderer then points at hud's own `hud-open` scheme so a plain click opens them (`adapters/omp-links.mjs`, [OMP](#omp)). A status over RPC does not show the renderer works. The focus view (`/focus`, [OMP](#omp)) is a transcript presenter in `adapters/omp-focus.mjs`, fed by `tool_call` and `tool_result`. No band, pane or spinner.

## Reply rewrites

OMP masks recognized credential fragments and unfinished private-key blocks while a reply is streaming. A harmless prefix look-alike at the end of a block may stay masked until the block finishes; finished-text rules, stored messages and provider context are unchanged.

The agent's reply is rewritten as it is drawn, with no instruction to the model. Before and after (Claude Code, defaults, in this repository's worktree):

```text
Landed #83 as e1500fb at 2026-10-13T20:56:00Z.
Edited /Users/me/code/harness/.claude/worktrees/wt/plugins/hud/hooks/mod.mjs:12 and plugins/hud/hooks/links.mjs:3:4,
see https://github.com/giocaizzi/harness/pull/84. Key: AKIAIOSFODNN7EXAMPLE

- lint: passed
- test — failed
- e2e (skipped)
```

```text
Landed  #83 as  e1500fb at  13 Oct 22:56 (1h ago).
Edited  harness[wt] › plugins/hud/hooks/mod.mjs:12 and  plugins/hud/hooks/links.mjs:3:4,
see  #84. Key:  AKIA••••••••

- lint: ✓ passed
- test — ✗ failed
- e2e (⊘ skipped)

1 ✓ · 1 ✗ · 1 ⊘
```

`#83` is purple (merged) and opens the PR, `e1500fb` is yellow and opens the commit, each path opens the editor at its line with the `harness[wt] › plugins/hud/hooks/` part dim, the name bold and `:12` peach, `#84` opens the PR, `✓ passed` is green, `✗ failed` red and `⊘ skipped` dim, the time teal with `(1h ago)` dim, and the masked key carries a lock in the warning colour.

| Setting | What it does | Glyph and colour |
|---|---|---|
| `replySecrets` | GitHub (`ghp_`, `gho_`, `ghs_`, `ghu_`, `ghr_`, `github_pat_`), Anthropic (`sk-ant-`), OpenAI (`sk-`, `sk-proj-`), AWS (`AKIA`, `ASIA`), Slack (`xox?-`) and bearer tokens keep their prefix, the rest becomes `••••••••`; a private key block keeps its BEGIN and END lines. Code spans, fenced code and URLs too, plainly. | lock (nf-fa-lock), warning colour; the mask dim |
| `replyUrls` | A bare URL, an autolink or a link labelled with its own URL gets a short label, the target kept: `owner/repo#12` (`#12` for this repository), `group/proj!4`, `site!31`, `AB#77`, `repo@e1500fb`, `repo › path:12`; any other URL over 40 characters `host/first/…/last`. A link with its own label is left. | nf-fa-github, nf-fa-gitlab, nf-cod-azure_devops, nf-fa-globe for any other host; kind colour |
| `replyRefs` | `#123`, `!45`, `owner/repo#12`, `AB#77` become links to the forge of `upstream`, else `origin` (rules below). A bare `#N` is always this repository's, so hud tells the agent to write `owner/repo#N` (GitLab `group/project#N`, Azure DevOps the full URL) for any other repository: a `hud:refs` section of the system prompt in Claude Code, a prompt guideline in pi; none when `replyRefs` is off or the session has no forge remote. | kind glyph and colour while the state is unknown |
| `replyState` | The reference's glyph and colour follow its state, read again after 5 minutes (30 seconds when the lookup failed, so a timeout or rate limit is not drawn wrong for the rest of the session), from `gh api repos/<repo>/issues/<n>`, `glab api projects/<repo>/(issues\|merge_requests)/<n>`, `az repos pr show` or `az boards work-item show`. A GitHub `#N` whose state is not known yet has no glyph, as it may be an issue or a pull request. A new session, `/clear` or `/refresh-refs` forgets every state (and every file and commit lookup) at once; in Claude Code `/refresh-refs` also redraws the replies, in pi it applies to the next replies, as a stored one is not drawn again. | open (nf-oct-issue_opened, git_pull_request) green, merged (git_merge) and an issue closed as completed (issue_closed) purple, closed (issue_closed, git_pull_request_closed) red, draft (git_pull_request_draft) and an issue closed as not planned (skip) grey, as GitHub draws them |
| `replyPaths` | An absolute path (POSIX, `~/`, or `C:\…`) that exists is shortened: under a repository `<repo> › <path>`, in a `.claude/worktrees/<x>` worktree `<repo>[<x>] › <path>`, under home `~/<path>`. | a file-type glyph by extension (nf-seti, nf-dev; nf-fa-folder for a folder); prefix dim, name bold |
| `replyFileLinks` | That path, or a relative `file.ext:line[:col]` resolved against the session's directory, becomes a link that opens the editor at the line; only files that exist (a folder opens `file://`). | nf-oct-code with a line; the line peach |
| `replyCommits` | 7 to 40 hex digits (with a digit and a letter) that `git cat-file -e <sha>^{commit}` finds in the session's repository link to the commit on the forge. | nf-oct-git_commit, yellow |
| `replyTimes` | An ISO-8601 time (`2026-10-13T20:56:00Z`, with or without seconds, fraction or offset) is drawn local: `13 Oct 20:56 (5h ago)`, the year added when not this one. | nf-fa-clock_o; the time teal, the relative part dim |
| `replyStatus` | A status word as a table cell, as a list item's last word after a separator (`:`, `—`, `–`, ` -`, `→`, `->`, `=`, `…`, or in parentheses) or first word when it is a symbol or upper case (`✓ lint`, `PASS lint`), or a `name: status` line: pass, passed, ok, success, ✓, ✅ → `✓`; fail, failed, error, broken, ✗, ❌ → `✗`; skipped, pending → `⊘`. A table or list with two or more gets its counts after it: `12 ✓ · 1 ✗`. Prose (`the tests passed`) is never touched. | green, red, dim |
| `replyRefColour` | true, false (true). Work-item references and forge URLs coloured from the theme: by state when known (`success` open, `merged`, `error` closed, `inactive` draft or not planned), else hud's link colour (`permission`, lavender), apart from the blue accent; a PR, issue or work item is told apart by its glyph, not its hue. Commit URLs and other pages keep their colours. The state glyph and the reference text are one span, so they share the colour. Off: the 0.17.0 colours (an unknown state by kind: PR mauve, issue green, work item blue). | green, purple, red, grey; else lavender |
| `glyphs`, `colour` | Turn every feature's glyph or colour off at once. | |
| `editor` | `vscode` (`vscode://file/<path>:<line>:<col>`), `cursor`, `zed`, `idea` (JetBrains `idea://open?file=…&line=…&column=…`), `sublime` (`subl://open?url=file://…`), `file` (`file://`, no line), or `custom`. | |
| `editorUrl` | The `custom` editor's URL, with `{path}` `{line}` `{col}`. | |
| `timeFormat` | `both` (`13 Oct 20:56 (5h ago)`), `absolute`, `relative`. | |

Every `reply*` setting is a picker: `on` (the default: glyph and colour as `glyphs` and `colour` say), `off`, `no-glyph`, `no-colour` or `plain` (neither). `glyphs` and `colour` default to true, `editor` to `vscode`, `timeFormat` to `both`. With `NO_COLOR` set (any non-empty value) every rewrite is plain: no glyph, no colour, links and masks still there.

Every transform but secret masking leaves fenced code (also while a reply still streams in an unclosed fence), a table already drawn in characters (each paragraph holding a `+---+` or `┌──┐` border or a `│` row, whose padding a rewrite of another width would shift), code spans, existing markdown links and autolinks alone, and runs in the order of the table, so a later one never rewrites an earlier one's link. A lookup (a file, a `.git` above it, a commit, a state) never holds the drawing: the reply is drawn as written, and again once the answer is in, cached for the session (a state for 5 minutes).

How each harness draws it:

- **Claude Code.** A `ui.render` hook on `AssistantMessage`, display only: the stored message and the model keep the plain text. Markdown carries no colour and Claude Code refuses escape sequences in a rewritten reply (checked on 2.1.296), so each transform marks its spans (`markup.mjs`, Unicode noncharacters) and the hook draws the reply as a tree of its own: a line holding a marked span becomes a Text row with coloured Text and Link elements (any scheme, so `vscode://` too), a markdown table holding one is drawn as a table of its own, and every other block stays the engine's Markdown. A span's colour is a theme key there (`success`, `merged`, `error`, `inactive`, `permission`), so a theme recolours the references (`replyRefColour`); pi and OMP draw no colour for rewrites. That table keeps its cells' colour and links (`vscode://` too) and the separator row's alignment; each column is as wide as its widest cell, measured in terminal cells (wide characters and emoji two), and a table wider than the viewport (`e.viewport.columns`, less the two-column gutter) narrows its widest columns, their cells wrapping at spaces and splitting a longer word. Every cell is a Box of its column's width, so a character whose width the estimate gets wrong never shifts a border. Colours are theme keys where the theme has one (`success`, `error`, `merged`, `inactive`, `warning`), so a light theme stays legible. A lookup that lands redraws the reply (`$.ui.invalidate`).
- **pi.** `message_end` replaces the finished message, so the session file and the model's next turn see the rewrite: the masked secret leaves the context, and every link keeps its target (full path, URL) in the markdown. Glyphs, no colour: pi's markdown takes none and an escape sequence would be stored. The message is stored once, so its lookups are waited for, at most 1.5 s. The full set runs only with a TUI and a terminal that draws OSC 8 links (pi-tui's detection); in `pi -p`, JSON or without OSC 8 only secrets are masked, plainly. `replyTimes` is off by default there: a stored `5h ago` goes stale.
- **Copilot CLI, VS Code, Codex, opencode.** No hook rewrites what a reply shows; see [#82](https://github.com/giocaizzi/harness/issues/82) and [compatibility](compatibility.md).

Work-item reference rules (`replyRefs`, `core/forge/links.mjs`):

- URLs, built from the remote with no API calls: GitHub, and Enterprise hosts named `github…`, `#N` and `owner/repo#N` go to `<host>/<repo>/issues/N` (GitHub redirects a PR); GitLab `#N` to `/-/issues/N` and `!N` to `/-/merge_requests/N`, also as `group/proj#N` or `group/proj!N`; Azure DevOps `#N` and `AB#N` to `dev.azure.com/<org>/<project>/_workitems/edit/N` and `!N` to `…/_git/<repo>/pullrequest/N`. A reference the forge has no form for stays plain: `!N` and `AB#N` on GitHub, `owner/repo#N` on Azure.
- Which remote: `upstream` if it exists (in a fork the issues and PRs live on the parent), else `origin`, else the first `git remote` lists. The PR strip still reads `origin`.
- Left alone: a reference glued to a word or path (`x#1`, `a/#1`, `&#123;`, `C#7`, `github.com/o/r#1`), hex colours with letters (`#fff`, `#1a2b3c`), `#!` shebangs and `# headings`.

Known gaps: an all-digit hex colour (`#123456`) links as an issue; indented code blocks are not detected; a relative path is linked only with a line (`a.ts:3`, not `a.ts`); a path in a code span is left as written; inline markdown inside a coloured line is drawn by our row (bold, italic, code, links), so a rarer form (strikethrough, images, HTML) shows as written there.

### Configure

Claude Code: `/config`, rows `hud.replyPaths`, `hud.editor` and the rest (a change reloads the mod). Or in `~/.claude/settings.json`:

```json
{ "pluginConfigs": { "hud@giocaizzi-harness": { "options": { "editor": "cursor", "replyTimes": "off", "colour": false } } } }
```

OMP: `hud.json` in the agent directory OMP reports (`getAgentDir`: profiles and OMP's environment handled by OMP; XDG data, state and cache do not move it), the same keys, plus OMP's own `viewMode` and `clickableLinks` ([OMP](#omp)).

pi: `~/.pi/agent/hud.json` (or `$PI_CODING_AGENT_DIR/hud.json`), the same keys; read at each reply, so no restart:

```json
{ "editor": "zed", "replyTimes": "on", "replyStatus": "no-glyph" }
```

Common changes:

- Open files in another editor: `editor` = `cursor`, `zed`, `idea`, `sublime` or `file`; for any other, `editor` = `custom` and `editorUrl` = e.g. `nvim://open?file={path}&line={line}`.
- No glyphs (a font without Nerd Font icons): `glyphs` = false; for one feature only, that feature = `no-glyph`.
- Monochrome: `colour` = false (Claude Code then hands the engine plain markdown again), or set `NO_COLOR`.
- Turn one rewrite off: that feature = `off`.

## Look

OMP's look in Claude Code, drawn by the mod: tool calls as cards or concise rows, edits as a diff gutter, markdown and code in OMP's styling, tinted notices. The status line is unchanged. Every feature is its own setting and independent of the others; with all of them off hud draws exactly what it drew before. Colours are theme keys, so the [theme](#theme) in use, Catppuccin or any other, decides them.

| Setting | Values (default) | What it does |
|---|---|---|
| `toolCards` | true, false (true) | Each tool call as a framed card: title in the top edge, output collapsed to its last rows, the time in the bottom edge. Off: the engine's rows. |
| `toolCardBorder` | round, single, bold, double (round) | The card frame. |
| `toolCardRows` | 1 to 200 (20) | Rows a card section shows. Bash and generic tool output and an Agent result keep their last rows (`… N earlier lines` above them); a command, an Edit or Write preview, Grep and Glob results and WebFetch and WebSearch results keep their first (`… N more lines` below). |
| `toolCardFill` | true, false (true) | A card's background follows its state (running, done, failed), in the theme's message backgrounds. |
| `toolCardColors` | true, false (true) | OMP's palette on cards: finished frame in `inactive`, title in the accent, section labels (`Output`) in `permission`, output rows in `inactive`, a running card's fill in `userMessageBackgroundHover` (not `userMessageBackground`). Off: the 0.17.0 colours. |
| `toolOutputColor` | true, false (true) | A command's own foreground colours and bold, dim, italic and underline in card output; every other escape sequence, backgrounds, inverse, conceal and blink are stripped. Off: plain output. |
| `toolCardFailFrame` | neutral, state (neutral) | neutral: a failed card keeps the neutral frame; the red is its `✗` mark (in the top edge; the word `failed` with `toolGlyphs: none`), the exit and the error text, as in OMP. state: the frame takes the error tone, as before. |
| `toolCardTimeout` | true, false (true) | The bottom edge shows a Bash call's timeout after its time (`⏱ 4.2s/2m`) when its input sets one; other tools' timeouts (an MCP server's may be seconds) are not shown. Off: the time alone. |
| `toolDetail` | grouped, detailed, concise, hidden (detailed) | grouped: the engine's own rows, consecutive calls collapsed into one group row, no cards (hud only decorates the rows, as with `toolCards` off); detailed: cards (or the engine's rows); concise: one row per call (time, glyph, tool, intent, elapsed); hidden: no tool rows but failed calls. `/tools` changes it for the session. |
| `toolHeaders` | true, false (true) | Tool-specific titles and bodies in cards and concise rows. Off: the tool name and its input. |
| `toolCommandMeta` | true, false (true) | The Bash command row annotated as in OMP: `make validate +err → grep -B2 "ERROR" ↑ first 20  exit 2 · 4.2s`. The program is accented, flags and quoted words coloured, `2>&1` drawn as `+err`, a pipe as `→`, a trailing `head`/`tail` as `↑ first N`/`↓ last N`, and a failed call ends with its exit code and time. A multi-line command keeps its rows. Off: the command as written. |
| `toolPathStyle` | repo, relative (repo) | Paths in Read, Edit, Write and NotebookEdit headers. repo: `<repo> › dir/file` in the session's directory (`<repo>[<worktree>] ›` in a worktree), `~/dir/file` under home, else absolute; the dim folder part shrinks from its left (`…/cards/card.mts`) when the row is narrow, so the file name stays. relative: relative to the session's directory, cut at the end, as before. |
| `toolGlyphs` | nerd, unicode, none (nerd) | Glyphs in cards, headers and concise rows: Nerd Font icons, `✎ 🔍 ⇶`, or none (which also draws the code hairline with `-`). |
| `diffGutter` | true, false (true) | An edit as OMP diff rows: line numbers, +/- markers, word changes marked. Off: the engine's diff under a compact header. |
| `diffHunks` | 1 to 100 (8) | Hunks an edit shows before the rest is counted. |
| `diffRows` | 1 to 500 (40) | Rows an edit shows before the rest is counted. |
| `codeFrame` | true, false (true) | Fenced code between hairlines naming its language (`╌╌ ts ╌╌`) instead of fences. |
| `codeFrameWidth` | 10 to 400 (80) | The most columns a hairline takes. |
| `codeFrameColor` | true, false (true) | Code frame hairlines in `inactive`, as OMP. Off: `subtle`, as 0.17.0. |
| `markdown` | true, false (true) | Headings, lists, quotes, rules and inline code coloured from the theme: H1 underlined, H2 and H3 coloured, list markers and the quote bar in accent colours. |
| `markdownColors` | true, false (true) | Bold and italic in `remember` (pink), link labels in `permission` (lavender) and inline code in `suggestion` (blue, the accent's colour in hud's theme), as OMP. Off: the 0.17.0 colours (inline code `success` green). |
| `notices` | true, false (true) | The notices under the logo by tone: `Warning:` and `Error:` lead in the theme's colours, others dim with `※`. |
| `spinner` | tool, native (tool) | tool: the spinner names the running tool; native: the engine's word. |

Hook order: tool detail first, then cards, then the existing tool-row decoration. Tool detail handles `concise` and `hidden` and passes `grouped` and `detailed` on; cards draw their own tree when on and the level is not `grouped`, else the engine's row reaches the decoration. Every look hook draws on the terminal only (other surfaces get the engine's drawing) and is registered with `.catch`, so a failure or a refused tree falls back to the engine's own drawing.

- **Cards.** The frame is drawn from text rows: a Box border cannot carry a label and absolutely positioned labels are not drawn. The label is fit to the room (a path's folder shrinks first, then the label is cut); the output is collapsed to `toolCardRows` with a dim count. ctrl+o cannot expand a card: an unfolded tool group's rows report `isExpanded` like the ctrl+o view, so hud cannot tell them apart. Turn `toolCards` off, or `/tools`, for the engine's rows.
- **Card fill.** With `toolCardColors` a running card is filled with `userMessageBackgroundHover` (a neutral grey on Claude's built-in themes, `#313244` on hud's), so it stays apart from a finished card's `bashMessageBackgroundColor`. With `toolCardColors: false` the 0.17.0 key `userMessageBackground` returns, which on hud's theme is now `#181825`, the finished fill, so running and finished cards then share one fill.
- **Focus view.** With `viewMode: "focus"` the engine draws a whole turn as one ToolGroup summary line (`Searched for 1 pattern, read 3 files, ran 1 shell command · 1 failed`) and fires no ToolUse or ToolResult for its calls. hud reads `viewMode` once at session start and, when it is `focus`, leaves every ToolGroup to the engine (cards and tool detail alike), so the summary line stays. Known limit, setting only: no prop or event marks focus, so a `/focus` toggle in the session (or Remote Control) is not seen. Focus turned on by `/focus` with `viewMode` unset: hud still unfolds the turn into cards; set `"viewMode": "focus"` in settings, or use `/tools grouped`. Focus turned off by `/focus` with `viewMode: "focus"`: Read and shell groups draw as the engine's, while a call drawn on its own (Edit, Write, Agent) is still a card.
- **Not matched from OMP.** OMP stamps each card's top-right corner with the wall-clock time and draws a run of commands as one grouped card. hud draws neither: the engine gives a mod one `ToolUse` row per call, so calls cannot share a card, and the clock stamp is not drawn.
- **Command row.** `toolCommandMeta` reads only the call's input and result: the exit code comes from the failed result's `Exit code N` line, the time from hud's own timing. A command it cannot split (an unclosed quote) is drawn as written.
- **Tool detail.** `/tools grouped|detailed|concise|hidden|reset` changes the level for the session only; `/tools` alone shows it. `hidden` keeps failed calls. `grouped` hands every tool row, result and group back to the engine for the session, so its collapsed group rows return; with cards on, `detailed` unfolds each group into one card per call.
- **Tool output colour.** Tool output (Bash stdout and stderr, the generic card's text output) is parsed for SGR (`CSI … m`) only. Kept: 0 (reset), 1, 2, 3, 4, 22, 23, 24, 30-37, 90-97, 38;5;n, 38;2;r;g;b and 39. Dropped: backgrounds (40-47, 49, 100-107, 48;…), inverse 7, conceal 8, blink 5 and 6, strikethrough and every other code. Every other escape (cursor moves, erase, OSC including OSC 8 links and titles, bell), C0, DEL and C1 control characters are stripped as before, so a row's printable text is exactly what the off switch shows. Colours become Text props (`ansi256(n)`, the 16 ANSI colours as 0-15 so the terminal's own palette draws them, or `#rrggbb`; Claude Code's mod API refuses `ansi:red`), never escapes in the text: each row's width is measured on the clean text and no colour reaches past the frame; the frame, fill and labels keep hud's colours. Colour carries across rows of one stream as in a terminal. Spoofing: a command's colour can still mimic a status (a green check) or set a foreground close to the card's fill to hide text; backgrounds, inverse and conceal are dropped for that reason, the card's own status (frame, mark, exit) is hud's, and `toolOutputColor: false` shows plain output. Not mitigated yet: a foreground equal or close to the card fill, or dim plus a near-fill colour, still hides text from the reader while the model reads it. It is tracked in [issue #486](https://github.com/giocaizzi/harness/issues/486); a contrast floor needs the fill colour, which hud cannot see.
- **Per-tool headers.** Bash, Read, Grep, Glob, Edit, MultiEdit, Write, NotebookEdit, Agent (Task), WebFetch and WebSearch have their own; any other tool (MCP and the rest) gets a generic one: the tool name, its input's intent, its output.
- **Diff gutter.** Rows come from the Edit result's `structuredPatch`: new line numbers, `-` and `+` markers, leading spaces as dim `·`, backgrounds from the theme's diff keys, the changed words of a lone removed and added pair marked. Off: the engine's diff under a compact header.
- **Markdown.** hud draws its own rows for headings, lists, quotes, rules and paragraphs; tables stay the engine's, and inline code is `suggestion` with `markdownColors` (blue `#89b4fa` in hud's theme, OMP's inline code colour; on another theme, that theme's suggestion colour), `success` green without. `isSummary` blocks are left alone, and the look stands down under `colour: false` or `NO_COLOR`, where the reply stays plain markdown for the engine. Known gap: rarer inline forms (strikethrough, images, HTML) show as written, and each source line is its own row, so hard-wrapped paragraphs do not reflow and 4-space indented code (or a fence indented more than 3 spaces) is drawn as text rows. A fence closes only with a run of the same character at least as long as its opening.
- **Code frame.** A `CodeBlock` hook on the engine's path, keeping the engine's highlighting; the same hairline is drawn inside styled replies. The hairline is `╌` and falls back to `-` with `toolGlyphs: none`. The lowest Claude Code version with the `CodeBlock` render site is unverified (the changelog does not name it): it works on 2.1.332, while the 2.1.309 test kit that CI pins cannot mount `CodeBlock`, so there the CodeBlock tests log `skip:` and end early ([#478](https://github.com/giocaizzi/harness/issues/478)).
- **Notices.** The `InfoNotice` hook tints by tone.
- **Spinner.** The running tool's icon and verb, as before; `native` hands the word back to the engine.

### Configure the look

- Turn a feature off: `/config`, rows `hud.toolCards`, `hud.diffGutter`, `hud.markdown`, `hud.toolOutputColor` and the rest of the [Look](#look) table, or in `~/.claude/settings.json`:

```json
{ "pluginConfigs": { "hud@giocaizzi-harness": { "options": { "toolCards": false, "diffGutter": false } } } }
```

- Change tool detail for this session: `/tools concise` (`grouped`, `detailed`, `hidden`, `reset`). `/tools grouped` brings back the engine's grouped rows without cards; `/tools reset` returns to the setting.
- Pick the theme: `/theme`, "Catppuccin Mocha" (from hud) ([Theme](#theme)).
- OMP: set the keys in the [OMP](#omp) table, for example `omp config set display.toolActivity concise`.

### Theme

hud ships `themes/catppuccin-mocha.json`: Catppuccin Mocha on the dark base (accent blue, diff backgrounds, message backgrounds, subagent colours). A plugin cannot select a theme: pick "Catppuccin Mocha" (from hud) in `/theme`, which stores `custom:hud:catppuccin-mocha` as the theme. To go back, pick another one. The theme follows OMP's dark-catppuccin for the user message background (`#181825`), selection (`#313244`) and the bash-mode border (teal `#94e2d5`). The accent (`claude`: card titles, the running card frame, the rate-limit fill, Claude's brief label) is Catppuccin blue `#89b4fa`, not mauve, so the mauve of reply PR links (`#cba6f7`, hard-coded in `core/markup.mts`) and `merged` stands apart from it; your brief label takes the mauve in exchange. `suggestion` (H3 headings, inline code, suggestions) and the reply's host links stay the same blue as the accent, as OMP draws inline code; Claude Code's native inline code colour is `permission` (lavender here), which hud keeps for link labels. The OMP side matches it through its own theme, shipped separately in the dotfiles, not by hud.

### OMP

OMP draws cards, concise rows, diffs and markdown natively, so hud adds none of them. It adds what OMP lacks: Claude Code's focus view, and web links that open on a plain click.

- **Focus view.** Each prompt's run of tool calls (`agent_start` to a terminal `agent_end`) draws as one summary line on its first call, `Searched for 1 pattern, read 2 files, ran 2 shell commands, wrote 1 file · 1 failed`; the run's other calls are hidden. Edits carry the run's `+added -removed`, a running call adds `…`, and the line updates as each result lands. `Ctrl+O` expands every call as OMP draws it. It is a transcript presenter (`registerTranscriptPresenter`): display only, so the session, `/export` and the model context keep every call, and calls from before hud loaded (a resumed session) draw as `display.toolActivity` says.
- **Turn it on.** `/focus` toggles it for the session (`/focus on`, `/focus off`); `"viewMode": "focus"` in `hud.json` keeps it on from session start and wins over `/focus`. Off is the default: hud answers nothing and `display.toolActivity` governs. OMP asks presenters only while `extensionRenderers.transcriptPresenters` is on; with the setting unset, focus turns it on for the running process only (never written to your config), and with it set to `false` hud keeps your choice and tells you once to run `omp config set extensionRenderers.transcriptPresenters true`. An OMP without transcript presenters gets a notice instead.
- **Clickable links.** A terminal mouse report has no Cmd bit, so under tmux with `mouse on` a Cmd+click on a reply's link reaches OMP as a plain click, and OMP opens only links whose scheme an extension claimed. hud claims `hud-open` and, after its own reply rewrite (so its issue, PR and commit links count too), points every `http`/`https` link of a drawn reply at it: `[label](https://u)` keeps its label, a bare URL or `<https://u>` becomes a link labelled with itself. Code (fenced, indented, inline), images and other schemes are left alone. A click runs the system opener (`open` on macOS, `xdg-open` on Linux and the BSDs, `rundll32 url.dll,FileProtocolHandler` on Windows) through `execFile`, never a shell, after validating the URL again: `http` or `https`, no user or password, no control characters, at most 8192 characters; anything else is ignored, and an opener that fails is a notice. Display only: the session and the model context keep the reply as written.
- **What you see.** OMP draws a claimed link as its label alone, so every URL the model wrote shows after its label, whether the model or hud gave it that label: `the docs (https://example.com/docs)`, `giocaizzi/harness#12 (https://github.com/giocaizzi/harness/issues/12)`, both parts clickable, so a label cannot hide where it goes (as OMP draws ordinary links with `tui.showLinkUrl`). Links hud makes itself from the repository (`#3`, a commit) show only their label.
- **Settings.** `"clickableLinks": false` in `hud.json` turns it off (on by default). It works only while OMP can route a pick: `extensionRenderers.assistantText` on, a plain terminal (not Tern), and the link-hint key (`app.links.hint`, Alt+O) bound or `tui.mouse` on; otherwise links draw as before. Clicks reach OMP in fullscreen whatever `tui.mouse` says; inline they need `tui.mouse`. hud turns `tui.mouse` on for the running process when you left it unset (never written to your config); with it set to `false` hud keeps your choice and tells you once how to turn it on. Side effect of `tui.mouse`: OMP captures the mouse, so native text selection becomes Shift+drag (Option+drag in iTerm2), and inline the wheel scrolls OMP instead of the terminal's scrollback. OMP exports no handle for `tui.mouse`, so hud makes one with the class of the handle it does export; that override lands only while hud loads, before the UI starts (`/reload` does not apply it).
- **Limits.** `http` and `https` only: OMP reserves `file:`, `mailto:` and its own schemes for itself, and opening local files from a model's reply is a separate security decision, so file links stay as OMP draws them. An OMP without `registerLinkScheme` keeps links as they were.

The matching OMP settings for the rest:

| OMP setting | Value | Matches |
|---|---|---|
| `display.toolActivity` | `detailed`, `concise` or `hidden` | `toolDetail` |
| `tui.colorfulMarkdown` | `true` | `markdown` |
| theme | a Catppuccin theme | the Catppuccin Mocha theme above |
| `statusLine.preset` | `custom` | hud's status line |
| `statusLine.separator` | `none` | |
| `statusLine.transparent` | `true` | |

Order the status-line segments like hud's line: model, mode, context %, usage, cost, path, git and pr under the prompt, the cache facts on the border above it, where hud's band puts them. hud's bracketed `[icon value]` parts cannot be matched in OMP: its composer draws its own ` · ` separator. OMP 19.3.0 has no hairline code frame setting; newer OMP releases do, as `tui.codeFrame` (not verified here).

## Install

```bash
/plugin install hud@giocaizzi-harness          # Claude Code
```

Claude Code status line, in `~/.claude/settings.json` (the marketplace clone has a stable path; the plugin cache path changes with every version):
`"statusLine": { "type": "command", "command": "node ~/.claude/plugins/marketplaces/giocaizzi-harness/plugins/hud/hooks/statusline.mjs claude" }`

Claude Code agent-panel rows, beside it: `"subagentStatusLine": { "type": "command", "command": "node ~/.claude/plugins/marketplaces/giocaizzi-harness/plugins/hud/hooks/statusline.mjs subagent" }`

They need `node` 22+ on PATH and a Nerd Font in the terminal (icons show as boxes otherwise). Managed machines set them from the dotfiles.

OMP: `omp plugin install hud@giocaizzi-harness`, then restart ([install.md](install.md#omp)); the reply rewrites also need `extensionRenderers.assistantText`.

opencode: `make install HARNESS=opencode` ([install.md](install.md#opencode)) adds `plugins/hud/hooks/opencode-tui.mjs` of the checkout to the `plugin` list of `~/.config/opencode/tui.json`, keeping the rest of that file; a `tui.json` with comments is left alone, and the installer prints the entry to add by hand.

## Verify

```bash
make check                          # node tests + `claude plugin test plugins/hud`
echo '{"model":{"display_name":"M"},"context_window":{"used_percentage":40}}' | node plugins/hud/hooks/statusline.mjs claude
echo '{"columns":80,"tasks":[{"id":"a","agentType":"Explore","status":"running","label":"L","startTime":0,"model":"claude-haiku-5-5","effort":"low","tokenCount":1200}]}' | node plugins/hud/hooks/statusline.mjs subagent
```

Reply rewrites, live: in a repository with a GitHub, GitLab or Azure DevOps remote, ask the agent to "reply with exactly" the before text under [Reply rewrites](#reply-rewrites), with a path, a commit and an issue of that repository. Claude Code (with hud installed, or `claude --plugin-dir plugins/hud`) and pi (in a terminal that takes OSC 8 links, such as Ghostty, iTerm2, WezTerm or kitty; inside tmux only with the `hyperlinks` terminal feature on an attached client) draw the after text: each reference, commit, path and URL an OSC 8 link, the statuses and their counts, the masked key. pi needs no login for this: point a `models.json` at a scripted Chat Completions server, as `tests/e2e/mock-llm.mjs` does. Checked on 2026-10-14 through a pseudo-terminal: Claude Code 2.1.296 drew `#83` first in the issue colour, then purple with the merged glyph once `gh` answered, `vscode://file/…/mod.mjs:12:1` around `harness[agent-…] › plugins/hud/hooks/mod.mjs:12`, the commit link, the statuses in the theme's `success` and `error` colours, a drawn table and `AKIA••••••••`; pi 1.2.0 drew the same links (`vscode://` too), glyphs (the merged one included) and masks, without colour.

In a live Claude session the band shows the cache and TTL after the first turn and the sparkline after two; `/weather` opens the pane; the spinner names a running tool. pi and OMP draw no hud footer; their reply rewrites are checked as above. In opencode the prompt's right side shows `[ scout · <model> · <variant>]` while a `task` subagent runs (a variant only when one is chosen); `make e2e` checks that `tui.json` lists the plugin and that `task` runs scout as a child session, but `opencode run` has no TUI, so the drawing is checked by hand: checked on 2026-10-24 with opencode 1.19.0 in tmux against `tests/e2e/mock-llm.mjs` (`MOCK_SUBAGENT=1`, the child's command a `sleep`), which drew `[ scout · mock]` while scout ran and nothing after; with `opencode run --variant high` the child's messages carried `variant: high`.

The look, live: in a scratch repository inside tmux, run `GUARD_STOP_CHECK=off GUARD_LIFECYCLE=off GUARD_OTEL=off GUARD_PUSH_SCAN=off claude --plugin-dir plugins/hud` and give one prompt that runs Bash, Read, Grep, Edit, a long output, a failing command, a subagent and ends with a markdown reply (headings, a list, a quote, a rule, a code block). Capture it with `tmux capture-pane -e -p` and compare with OMP on the same prompt. Checked on 2026-11-30 with Claude Code 2.1.332 and OMP 19.3.0. For the card details, add a failing `make` piped through `2>&1 | grep … | head -20` with a Bash `timeout`, and a Read of a long path outside the session, at widths 80 and 150: the failed card keeps a grey frame with a red `✗`, the command row reads `make +err → grep -B2 ERROR ↑ first 20` (a failed one ends `exit 2 · <time>`), the bottom edge `⏱ <time>/30s`, and the path keeps its file name (`…/cards/settings.mjs`). For `grouped`, run the same prompt once after `/tools grouped` and once with `toolCards: false`: the rows (`Read 3 files, listed 1 directory, ran 1 shell command · 1 failed`) and the ctrl+o transcript are the same. Checked on 2026-11-30 with Claude Code 2.1.332. Focus: start with `--settings '{"viewMode":"focus"}'` and give a prompt of several Read, Glob and Bash calls (one failing); with hud on, the turn shows the engine's one summary line, the same as without hud. Checked on 2026-11-30 with Claude Code 2.1.332. Palette: run a prompt that prints a colour swatch (`printf '\e[31mred \e[1;32mbold green \e[38;5;208morange \e[38;2;137;180;250mblue\e[0m\n'`) and a markdown reply with bold, italic and a link, and capture with `tmux capture-pane -e -p`: expect the finished frame and code hairlines `#969cb5`, title `#89b4fa` (a reply PR link stays `#cba6f7`), `Output` label `#b4befe`, output rows `#969cb5` with the swatch in its own colours, bold and italic `#f5c2e7`, link `#b4befe`; with `toolOutputColor: false` the swatch is plain. Checked on 2026-11-30 with Claude Code 2.1.333.

OMP focus, live: run OMP in tmux against the scripted model of `tests/e2e/mock-llm.mjs` on a throwaway home (as `tests/e2e/omp.mjs` sets it up: `HOME`, `PI_CODING_AGENT_DIR` and XDG directories under a temporary directory, a `mock` provider in `models.yml`) with `omp --offline --model mock/mock -e plugins/hud/hooks/omp-entry.mjs`, `MOCK_SCRIPT` scripting grep, two reads, a failing and a passing `bash` and a `write`. With `display.toolActivity: concise` and `extensionRenderers.transcriptPresenters` unset, `/focus` turns the six rows into `Searched for 1 pattern, read 2 files, ran 2 shell commands, wrote 1 file · 1 failed`, `Ctrl+O` shows every call in full, a second prompt gets its own line (`Read 1 file, ran 2 shell commands… · 1 failed` while a call runs), and `/focus off` brings the rows back; the throwaway `config.yml` stays without the setting. Checked on 2026-12-02 with OMP 19.4.1.

OMP links, live (OMP 19.4.1, macOS): the same setup with a recording `open` script first on `PATH` and a scripted reply ``Links: [the docs](https://example.com/docs), bare https://example.org/page, see #3, and `curl https://example.net/code`.`` plus a line `Forge: https://github.com/giocaizzi/harness/issues/12 end`, in a repository whose `origin` is `git@github.com:o/r.git`. OMP draws `the docs (https://example.com/docs), bare https://example.org/page, see #3, and curl https://example.net/code.` and `Forge: giocaizzi/harness#12 (https://github.com/giocaizzi/harness/issues/12) end`, links underlined. OMP runs inside tmux (`mouse on`), and the clicks go to a tmux client of that server (as a terminal would send them): clicking `the docs`, the bare URL, `#3`, `giocaizzi/harness#12` and its URL opens `https://example.com/docs`, `https://example.org/page`, `https://github.com/o/r/issues/3` and the issue twice; the code span opens nothing. Inline and fullscreen alike with `tui.mouse` unset (the pane reports all mouse motion: hud turned it on); with `tui.mouse: false`, fullscreen still opens them and inline opens nothing, with hud's one-time notice; with `"clickableLinks": false` the reply draws OMP's own links and nothing opens. Checked on 2026-12-03.
