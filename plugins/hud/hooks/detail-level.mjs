// The tool detail level now, shared by the tool detail and cards hooks: this session's `/tools` override, else the
// `toolDetail` setting.
import { atom, read, update } from 'claude-code'
import { detailSettings, parseLevel } from '../core/detail/settings.mjs'

// The `/tools` override of this session (null: the setting).
const toolDetail = atom({ plugin: 'hud', key: 'toolDetail' }, null)

export async function levelOf($, options) {
  return parseLevel(await read($, toolDetail)) ?? detailSettings(options).level
}

// The session override alone (null: none).
export async function sessionLevel($) {
  return parseLevel(await read($, toolDetail))
}

export async function setSessionLevel($, level) {
  await update($, toolDetail, () => level)
}
