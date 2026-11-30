// Markdown look: a reply drawn as rows of our own (headings, lists, quotes, rules, paragraphs, code frames), outside
// the reply rewrites. `replyText($, e)` (reply.mjs) is the reply text after hud's rewrites. The hook stands down
// (the rewrite hook then runs unchanged) off the terminal, in the expanded summary, and under `colour: false` or
// NO_COLOR, where the reply stays plain.
import { toTree } from '../core/markup.mjs'
import { glyphSet } from '../core/look/glyphs.mjs'
import { hairline } from '../core/code/hairline.mjs'
import { codeFrameSettings } from '../core/code/settings.mjs'
import { markdownRows } from '../core/markdown/rows.mjs'
import { markdownSettings } from '../core/markdown/settings.mjs'
import { drawLine, frameWidth } from './code-frame.mjs'
import { replyText } from './reply.mjs'

export function registerMarkdown(on, options) {
  const cfg = markdownSettings(options)
  on('ui.render', { component: 'AssistantMessage' }, async ($, e, next) => {
    if (e.surface !== 'terminal' || !cfg.enabled || e.props.isSummary || options.colour === false) return next(e)
    if (await $.env.get('NO_COLOR')) return next(e)
    const el = $.ui.resolve(e)
    const columns = e.viewport?.columns
    const frame = codeFrameSettings(options)
    const look = { row: markdownRows(el, columns ?? 0, cfg.colors) }
    if (frame.enabled)
      look.fence = (lang, src) => {
        const h = hairline(lang, frameWidth(frame.width, columns), glyphSet(options) === 'none', frame.color ? 'inactive' : 'subtle')
        return [drawLine(el.Text, h.top), el.Code({ source: src, language: lang || undefined }), drawLine(el.Text, h.bottom)]
      }
    return toTree(await replyText($, e), el, { first: e.props.isFirstOfReply, columns, look })
  }).catch(($, e, next) => next(e))
}
