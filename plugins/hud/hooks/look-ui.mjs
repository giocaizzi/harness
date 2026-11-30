// What the look features' hook adapters share: a Line of spans drawn as Text, and a call's status from its props.
// Stateless; each feature keeps its own settings and state.
import { clean } from '../core/look/text.mjs'

// One span as a Text, with only the props the span sets; its text cleaned of what a Text refuses.
export function spanText({ Text }, s) {
  const props = { children: [clean(s.text)] }
  if (s.tone) props.color = s.tone
  if (s.fg) props.color = s.fg
  if (s.bg) props.backgroundColor = s.bg
  if (s.bold) props.bold = true
  if (s.dim) props.dimColor = true
  if (s.italic) props.italic = true
  if (s.underline) props.underline = true
  return Text(props)
}

// One Line as a single truncating Text of spans (a blank line keeps its row).
export const lineText = (ui, line, extra = {}) =>
  ui.Text({ wrap: 'truncate-end', ...extra, children: line.length ? line.map((s) => spanText(ui, s)) : [' '] })

// The CallStatus of a ToolUse row's props.
export const callStatus = (p) => (p.isErrored ? 'error' : p.isInterrupted ? 'interrupted' : p.isRunning ? 'running' : 'ok')
