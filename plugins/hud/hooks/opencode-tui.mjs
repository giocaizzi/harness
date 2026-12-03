// opencode 2 TUI plugin: each running subagent of the session, with its model and variant (the effort), in the
// prompt footer's status row (`prompt.footer.status` slot). scripts/install.mjs writes a `tui.js` stub that re-exports
// it. opencode resolves `@opentui/solid` and `solid-js` to its own copies, so the text is built without JSX; node
// cannot load this file, so the tests take opencode-agents.mjs.
import { createElement, insert } from '@opentui/solid'
import { createSignal } from 'solid-js'
import { createChildren, EVENTS } from '../core/opencode-agents.mjs'

export default {
  id: 'giocaizzi.hud',
  setup(context) {
    const kids = createChildren()
    const [version, bump] = createSignal(0)
    const offs = EVENTS.map((type) =>
      context.data.on(type, (event) => kids.on({ type, data: event.data }) && bump((n) => n + 1)),
    )
    const release = context.ui.slot({
      append: 'prompt.footer.status',
      render: (props) => {
        const text = createElement('text')
        insert(text, () => (version(), props.sessionID ? kids.parts(props.sessionID) : ''))
        return text
      },
    })
    return () => {
      for (const off of offs) off()
      release()
    }
  },
}
