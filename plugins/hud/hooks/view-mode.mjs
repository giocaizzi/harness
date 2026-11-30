// Whether the engine draws the focus view, from the `viewMode` setting read once at session start and kept in hud's
// state. Setting only: no prop or event marks focus, so a `/focus` toggle in the session is not seen.
import { atom, read, update } from 'claude-code'
import { isFocusView } from '../core/detail/view.mjs'

// null: not read yet; else whether the view is focus.
const focus = atom({ plugin: 'hud', key: 'focusView' }, null)

export async function refreshFocusView($) {
  let value = false
  try {
    value = isFocusView(await $.settings.read({ key: 'viewMode' }))
  } catch {
    // settings unreadable: the default view
  }
  await update($, focus, () => value)
}

export async function focusView($) {
  return (await read($, focus)) === true
}
