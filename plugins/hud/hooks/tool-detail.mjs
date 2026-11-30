// Tool detail: show tool calls detailed (the engine's rows or the cards), concise (one row per call) or hidden, from the
// `toolDetail` setting or, for this session, `/tools`. Terminal only; any failure draws the engine's own row.
import { atom, read, update } from 'claude-code'
import { cardSettings } from '../core/cards/settings.mjs'
import { generic } from '../core/cards/generic.mjs'
import { conciseLine } from '../core/detail/concise.mjs'
import { detailSettings, parseLevel } from '../core/detail/settings.mjs'
import { duration } from '../core/format/display.mjs'
import { describe } from '../core/headers/describe.mjs'
import { headerSettings } from '../core/headers/settings.mjs'
import { glyphSet, glyphs } from '../core/look/glyphs.mjs'

// The `/tools` override of this session (null: the setting); how long each call took and when it started, by
// tool_use_id (tools.mjs writes the last two).
const toolDetail = atom({ plugin: 'hud', key: 'toolDetail' }, null)
const calls = atom({ plugin: 'hud', key: 'calls' }, {})
const starts = atom({ plugin: 'hud', key: 'starts' }, {})

const USAGE = 'Usage: /tools detailed|concise|hidden|reset'

const callStatus = (p) => (p.isErrored ? 'error' : p.isInterrupted ? 'interrupted' : p.isRunning ? 'running' : 'ok')

// A Line's spans as Texts in the theme's tones.
function spanText(Text, s) {
  return Text({
    color: s.tone,
    backgroundColor: s.bg,
    bold: s.bold,
    dimColor: s.dim,
    italic: s.italic,
    underline: s.underline,
    children: [s.text],
  })
}

const clockOf = (ms) => (ms == null ? '' : new Date(ms).toLocaleTimeString('en-GB', { hour12: false }))

// The level now: this session's /tools override, else the setting.
async function levelOf($, options) {
  return parseLevel(await read($, toolDetail)) ?? detailSettings(options).level
}

async function conciseRow($, e, options) {
  const { Text } = $.ui.resolve(e)
  const p = e.props
  const status = callStatus(p)
  const ctx = { cwd: await $.session.cwd().catch(() => null), glyphs: glyphs(glyphSet(options)) }
  const call = {
    tool: p.tool,
    input: p.input,
    output: p.output,
    status,
    elapsedMs: null,
    startedAt: null,
  }
  const described = (headerSettings(options).enabled ? describe(call, ctx) : null) ?? generic(call, ctx)
  const ms = status === 'running' ? undefined : (await read($, calls))[p.tool_use_id]
  const line = conciseLine({
    clock: clockOf((await read($, starts))[p.tool_use_id]),
    status,
    glyph: ctx.glyphs.tool(p.tool),
    tool: p.tool,
    intent: described.intent,
    elapsed: ms == null ? '' : duration(ms),
  })
  return Text({ children: line.map((s) => spanText(Text, s)) })
}

export function registerToolDetail(on, options = {}) {

  on('ui.render', { component: 'ToolUse' }, async ($, e, next) => {
    if (e.surface !== 'terminal') return next(e)
    const level = await levelOf($, options)
    if (level === 'detailed') return next(e)
    if (level === 'hidden' && !e.props.isErrored) return $.ui.resolve(e).Box({})
    return conciseRow($, e, options)
  }).catch(($, e, next) => next(e))

  on('ui.render', { component: 'ToolResult' }, async ($, e, next) => {
    if (e.surface !== 'terminal') return next(e)
    if ((await levelOf($, options)) === 'detailed') return next(e)
    return $.ui.resolve(e).Box({})
  }).catch(($, e, next) => next(e))

  on('ui.render', { component: 'ToolGroup' }, async ($, e, next) => {
    if (e.surface !== 'terminal') return next(e)
    const level = await levelOf($, options)
    const unfold = (e) => next({ ...e, props: { ...e.props, isExpanded: true } })
    if (level === 'concise') return unfold(e)
    if (level === 'hidden') return e.props.isCallsOnly === false ? unfold(e) : $.ui.resolve(e).Box({})
    return cardSettings(options).enabled ? unfold(e) : next(e)
  }).catch(($, e, next) => next(e))

  on('command.run', { command: 'tools' }, async ($, e) => {
    const arg = String(e.args ?? '').trim().toLowerCase()
    if (!arg) {
      const session = parseLevel(await read($, toolDetail))
      return { text: `Tool rows: ${session ?? detailSettings(options).level} (${session ? 'this session' : 'setting'}). ${USAGE}` }
    }
    const level = parseLevel(arg)
    if (!level && arg !== 'reset') return { text: USAGE }
    await update($, toolDetail, () => level)
    $.ui.invalidate('ui.render')
    return { text: level ? `Tool rows: ${level} for this session.` : `Tool rows: ${detailSettings(options).level} (setting).` }
  }).catch(($, e, next) => next(e))
}

export async function startToolDetail($) {
  await $.command.register({ name: 'tools', description: 'Show tool calls detailed, concise or hidden for this session' })
}
