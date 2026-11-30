// Info notices drawn as one row: a bold Warning or Error label, or a dim mark, with the command it suggests.
import { noticeLine } from '../core/notice/notice.mjs'
import { noticeSettings } from '../core/notice/settings.mjs'

const style = (s) => ({
  color: s.tone,
  backgroundColor: s.bg,
  bold: s.bold,
  dimColor: s.dim,
  italic: s.italic,
  underline: s.underline,
})

export function registerNotices(on, options = {}) {
  const { enabled } = noticeSettings(options)
  on('ui.render', { component: 'InfoNotice' }, async ($, e, next) => {
    if (!enabled || e.surface !== 'terminal') return next(e)
    const { Text } = $.ui.resolve(e)
    const line = noticeLine(e.props.text, e.props.command)
    return Text({ children: line.map((s) => Text({ ...style(s), children: [s.text] })) })
  }).catch(($, e, next) => next(e))
}
