// Code frame: a fenced block drawn between hairlines (`╌╌ ts ╌╌╌…` above, `╌╌╌…` below) instead of its fences, the
// code keeping the engine's highlighting. The ask at the opening line is answered at once (the fence streams as the
// engine draws it); only the closed block is framed.
import { codeFrameSettings } from '../core/code/settings.mjs'
import { glyphSet } from '../core/look/glyphs.mjs'
import { hairline } from '../core/code/hairline.mjs'

// A hairline Line as one Text.
export const drawLine = (Text, line) =>
  Text({ color: line[0]?.tone, children: [line.map((s) => s.text).join('')] })

// The hairline's width: the setting, and never past the viewport less the reply's margin.
export const frameWidth = (width, columns) => Math.max(1, columns ? Math.min(width, columns - 4) : width)

export function registerCodeFrame(on, options) {
  const cfg = codeFrameSettings(options)
  on('ui.render', { component: 'CodeBlock' }, async ($, e, next) => {
    if (e.surface !== 'terminal' || !cfg.enabled || !e.props.isClosed) return next(e)
    const { Box, Text } = $.ui.resolve(e)
    const h = hairline(e.props.language, frameWidth(cfg.width, e.viewport?.columns), glyphSet(options) === 'none', cfg.color ? 'inactive' : 'subtle')
    return Box({
      flexDirection: 'column',
      children: [drawLine(Text, h.top), await next(e), drawLine(Text, h.bottom)],
    })
  }).catch(($, e, next) => next(e))
}
