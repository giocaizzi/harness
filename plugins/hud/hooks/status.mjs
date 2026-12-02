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
      if (!e.agentId && (e.effort ?? null) !== (await read($, effort))) await update($, effort, () => e.effort ?? null)
    } catch {
      // the effort stays as it was
    }
    return yield* next(e)
  })

  // A matcher on the agent: tools.mjs holds the plugin's one matcher-less tool.call hook.
  on('tool.call', { agentId: /./ }, async ($, e, next) => {
    const r = await next(e)
    // Count the calls that were answered, not the denied ones; the least recently used id is evicted first.
    if (e.agentId && !('deny' in r && r.deny !== undefined)) {
      await update($, agentTools, (t) => {
        const { [e.agentId]: n = 0, ...rest } = t
        return Object.fromEntries(Object.entries({ ...rest, [e.agentId]: n + 1 }).slice(-KEEP_AGENTS))
      })
    }
    return r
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
    const list = (await maybe(() => $.agent.list())) ?? []
    const byId = new Map(list.map((a) => [a.id, a]))
    // `columns` is a top-level row's; a nested row's connector takes two columns a level.
    const depthOf = (a) => {
      const seen = new Set([a.id])
      let depth = 0
      for (let p = byId.get(a.parentId); p && !seen.has(p.id); p = byId.get(p.parentId)) {
        seen.add(p.id)
        depth++
      }
      return depth
    }
    const depth = depthOf(e.props)
    const columns = e.props.columns == null ? undefined : e.props.columns - 2 * depth
    const nameWidth = Math.max(own(e.props), ...list.filter((a) => ids.has(a.id) && depthOf(a) === depth).map(own))
    const tools = (await read($, agentTools))[e.props.id]
    const body = subagentRow(agentTask(e.props, tools), { now: await $.clock.now(), columns, nameWidth })
    return next({ ...e, props: { ...e.props, body } })
  }).catch(($, e, next) => next(e))
}
