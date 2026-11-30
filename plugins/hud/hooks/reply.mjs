// The reply's text after hud's rewrites (rewrite.mjs), shared by the markdown look (markdown.mjs) and the rewrite
// hook (mod.mjs): the lookups, the repository the references link to, and the redraw once a lookup lands. Display
// only: the stored message keeps the model's text. The state is per session; mod.mjs sets it.
import { createFacts } from '../core/rewrite/facts.mjs'
import { fetchState } from '../adapters/forge-state.mjs'
import { rewrite } from '../core/rewrite/rewrite.mjs'
import { settings } from '../core/rewrite/settings.mjs'

// argv's stdout, or null where it fails or is missing.
export function runner($, timeoutMs = 8000) {
  return async (argv) => {
    try {
      const r = await $.process.run(argv, { timeoutMs })
      return r.exitCode === 0 ? r.stdout : null
    } catch {
      return null // not a repository, or the tool is missing
    }
  }
}

// The reply rewrites' lookups (rewrite.mjs createFacts), cached for the session: files, commits, work-item states.
function replyFacts($) {
  return createFacts({
    stat: async (p) => {
      const s = await $.fs.stat(p).catch(() => null)
      return s?.kind === 'file' || s?.kind === 'dir' ? s.kind : null
    },
    commit: async (sha) => (await runner($, 3000)(['git', 'cat-file', '-e', `${sha}^{commit}`])) !== null,
    state: (r, ref) => fetchState(runner($, 8000), r, ref),
  })
}

let facts = null
let settling = false
let replyOptions = {}
// The repository a reply's work-item references link to (links.mjs linkRepo); null: no remote or another forge.
let linkTo = null

export const configureReply = (options) => {
  replyOptions = options
}
export const setLinkRepo = (repo) => {
  linkTo = repo
}
export const linkedRepo = () => linkTo
// Forget every lookup (a new session, /refresh-refs).
export function resetFacts($) {
  facts = replyFacts($)
}

// The reply text after hud's rewrites; a lookup still out is drawn as written, then the reply is drawn again.
export async function replyText($, e) {
  const env = { NO_COLOR: await $.env.get('NO_COLOR') }
  const o = settings(replyOptions, env, true)
  facts ??= replyFacts($)
  const cwd = await $.session.cwd().catch(() => null)
  const ctx = { repo: linkTo, cwd, home: (await $.env.get('HOME')) ?? (await $.env.get('USERPROFILE')), now: await $.clock.now() }
  const text = rewrite(e.props.text, o, ctx, facts)
  if (facts.pending && !settling) {
    settling = true
    void facts.settle(10_000).then(() => {
      settling = false
      $.ui.invalidate('ui.render')
    })
  }
  return text
}
