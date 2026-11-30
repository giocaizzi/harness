// Info notices drawn as one row: a bold Warning or Error label, or a dim mark, with the command it suggests.
import { noticeLine } from '../core/notice/notice.mjs'
import { spanText } from './look-ui.mjs'
import { noticeSettings } from '../core/notice/settings.mjs'

export function registerNotices(on, options = {}) {
  const { enabled } = noticeSettings(options)
  on('ui.render', { component: 'InfoNotice' }, async ($, e, next) => {
    if (!enabled || e.surface !== 'terminal') return next(e)
    const ui = $.ui.resolve(e)
    const line = noticeLine(e.props.text, e.props.command)
    return ui.Text({ children: line.map((s) => spanText(ui, s)) })
  }).catch(($, e, next) => next(e))
}
