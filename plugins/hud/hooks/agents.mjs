// The subagent tracker: each subagent of the session (`$.agent.list()`) with its state, model, effort, time, tokens,
// tool calls and cost, in `/subagents`; the band counts the running ones.
import { atom, read } from 'claude-code'
import { duration, tokens } from '../core/format/display.mjs'
import { sparkCells, sparkRange } from '../core/format/forecast.mjs'
import { modelName } from '../core/statusline.mjs'

// Written by status.mjs: the tool calls each subagent made.
const agentTools = atom({ plugin: 'hud', key: 'agentTools' }, {})
const PANE = 'subagents'
const GLYPH = { running: ['…', '#f9e2af'], completed: ['✓', '#a6e3a1'], failed: ['✗', '#f38ba8'], killed: ['✗', '#f38ba8'] }

// A one-row bar chart of the token readings as one Raster.
const spark = (Raster, key, values) =>
  Raster({ key, columns: values.length, rows: 1, cells: new Uint8Array(Uint32Array.from(sparkCells(values, 1, ...sparkRange(values))).buffer).toBase64() })

async function listAgents($) {
  try {
    return await $.agent.list()
  } catch {
    return [] // the list is unavailable
  }
}

export function registerAgents(on) {
  on('command.run', { command: 'subagents' }, async ($) => {
    const opened = await $.ui.open({ id: PANE, title: 'Subagents', focus: true })
    return { text: opened.isPlaced ? 'Subagents pane opened.' : 'Widen the terminal to see the subagents pane.' }
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button, Raster } = $.ui.resolve(e)
    const list = await listAgents($)
    const tools = await read($, agentTools)
    const now = await $.clock.now()
    return Box({
      flexDirection: 'column',
      children: [
        list.length ? null : Text({ dimColor: true, children: ['No subagents yet.'] }),
        ...list.map((a) => {
          const [glyph, color] = GLYPH[a.status] ?? ['·', undefined]
          const effort = a.effort ?? a.lastRequest?.effort
          const detail = [
            a.model ? modelName(a.model) : null,
            effort == null ? null : typeof effort === 'number' ? tokens(effort) : effort,
            a.status === 'running' ? duration(now - a.startTime) : null,
            `${tokens(a.tokenCount)} tok`,
            tools[a.id] ? `${tools[a.id]} tool${tools[a.id] === 1 ? "" : "s"}` : null,
            a.cost && a.cost.usd >= 0.005 ? `$${a.cost.usd.toFixed(2)}` : null,
          ].filter(Boolean)
          return Box({
            key: a.id,
            flexDirection: 'row',
            children: [
              Text({ color, dimColor: color === undefined, children: [`${glyph} `] }),
              Text({ children: [`${a.name ?? a.type} `] }),
              Text({ dimColor: true, children: [`${(a.label || a.description).split('\n', 1)[0]} · ${detail.join(' · ')} `] }),
              a.tokenSamples.length > 1 ? spark(Raster, `spark-${a.id}`, a.tokenSamples) : null,
            ].filter(Boolean),
          })
        }),
        Button({ label: 'Close', hotkey: 'q', onPress: () => $.ui.close({ id: PANE }) }),
      ].filter(Boolean),
    })
  })
}
