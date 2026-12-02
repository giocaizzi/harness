// Claude Code's status line and subagent rows, drawn through the `StatusLine` and `AgentRow` components instead of the
// deprecated `statusLine` and `subagentStatusLine` settings commands. A settings command that still draws wins: its
// `text` or `body` arrives set and passes through untouched.
import { atom, read, update } from 'claude-code'
import { agentTask, claudeStatusline, statusInput, subagentRow } from '../core/statusline.mjs'

// The main loop's effort as its last step asked for it, and the tool calls each subagent made (the newest ids only).
const effort = atom({ plugin: 'hud', key: 'effort' }, null)
const agentTools = atom({ plugin: 'hud', key: 'agentTools' }, {})
// Written by mod.mjs: the branch and the uncommitted changes.
const repo = atom({ plugin: 'hud', key: 'repo' }, null)
const KEEP_AGENTS = 50

// A value the engine cannot give (usage unavailable, no cwd) is undefined, never a failure of the draw.
async function maybe(fn) {
  try {
    return await fn()
  } catch {
    return undefined
  }
}

export function registerStatus(on) {
  // A streaming event: its hook is an async generator that forwards the stream untouched. A failed record is
  // dropped, never the step.
  on('turn.step', async function* ($, e, next) {
    try {
      if (!e.agentId && e.effort != null && e.effort !== (await read($, effort))) await update($, effort, () => e.effort)
    } catch {
      // the effort stays as it was
    }
    return yield* next(e)
  })

  // A matcher on the agent: tools.mjs holds the plugin's one matcher-less tool.call hook.
  on('tool.call', { agentId: /./ }, async ($, e, next) => {
    if (e.agentId) {
      await update($, agentTools, (t) => Object.fromEntries(Object.entries({ ...t, [e.agentId]: (t[e.agentId] ?? 0) + 1 }).slice(-KEEP_AGENTS)))
    }
    return next(e)
  }).catch(($, e, next) => next(e))

  on('ui.render', { component: 'StatusLine' }, async ($, e, next) => {
    if (e.props.text != null || e.props.isManaged || e.props.maxRows < 1) return next(e)
    const model = await maybe(() => $.session.model())
    const usage = await maybe(() => $.session.usage())
    const cwd = await maybe(() => $.session.cwd())
    const repoState = await read($, repo)
    const git = repoState?.branch ? { branch: repoState.branch, dirty: repoState.changes.files > 0 } : undefined
    const home = (await maybe(() => $.env.get('HOME'))) ?? (await maybe(() => $.env.get('USERPROFILE')))
    const now = Math.floor((await $.clock.now()) / 1000)
    const input = statusInput({ model, effort: (await read($, effort)) ?? undefined, cwd, usage })
    const text = claudeStatusline(input, { git, now, home }).trimEnd()
    return next({ ...e, props: { ...e.props, text } })
  }).catch(($, e, next) => next(e)) // a build without the component, or a failed read: the engine's line

  on('ui.render', { component: 'AgentRow' }, async ($, e, next) => {
    if (e.props.body !== undefined) return next(e)
    const ids = new Set(e.props.rowIds)
    const own = (a) => (a.name ?? a.type).length
    const nameWidth = await maybe(async () => Math.max(own(e.props), ...(await $.agent.list()).filter((a) => ids.has(a.id)).map(own)))
    const tools = (await read($, agentTools))[e.props.id]
    const body = subagentRow(agentTask(e.props, tools), { now: await $.clock.now(), columns: e.props.columns, nameWidth: nameWidth ?? own(e.props) })
    return next({ ...e, props: { ...e.props, body } })
  }).catch(($, e, next) => next(e))
}
