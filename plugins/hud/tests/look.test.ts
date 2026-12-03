import { expect, mock, test } from 'claude-code/testing'

// The look features (cards, per-tool headers, diff gutter, tool detail, markdown, code frame, notices, spinner) draw on
// the terminal only: the desktop surface gets the engine's own row. The engine is stood in by plain hooks beneath the
// plugin, so what a test finds is either the plugin's tree or that stand-in.
const SURFACES = ['terminal', 'desktop'] as const

const RUN = { isRunning: false, isErrored: false, isInterrupted: false }
const BASH_OUT = { stdout: 'alpha\nbeta', stderr: '', interrupted: false }
const BASH = { tool: 'Bash', input: { command: 'ls -la src', description: 'List src' }, output: BASH_OUT, ...RUN }
const PATCH = [{ oldStart: 1, oldLines: 3, newStart: 1, newLines: 3, lines: [' keep', '-old', '+  new', ' tail'] }]
const EDIT = {
  tool: 'Edit',
  input: { file_path: '/repo/src/app.ts', old_string: 'old', new_string: '  new' },
  output: { filePath: '/repo/src/app.ts', structuredPatch: PATCH },
  ...RUN,
}
const READ = {
  tool: 'Read',
  input: { file_path: '/repo/src/app.ts' },
  output: { type: 'text', file: { filePath: '/repo/src/app.ts', content: 'x\ny', numLines: 2, startLine: 1, totalLines: 2 } },
  ...RUN,
}

// A session in /repo, and an engine that draws a recognisable row for every component the look features take over.
async function setup($, on, seen: { expanded?: boolean; during?: () => Promise<void>; env?: Record<string, string>; settings?: Record<string, unknown> } = {}) {
  const clock = mock.clock(on)
  mock.env(on, seen.env ?? {})
  on('session.cwd', () => ({ value: '/repo' }))
  on('session.start', () => ({ cwd: '/repo' }))
  on('command.register', () => ({ value: undefined }))
  on('settings.read', () => ({ value: seen.settings ?? {} }))
  on('process.run', () => ({ value: { exitCode: 1, stderr: '', stdout: '', isStdoutTruncated: false, isStderrTruncated: false } }))
  // The engine's own tool call: it takes 1.5 s, so the card and the row have a time to show.
  on('tool.call', async () => {
    await seen.during?.()
    await clock.advance(1500)
    return { result: BASH_OUT } as never
  })
  on('ui.render', { component: 'ToolUse' }, ($$, e) => $$.ui.resolve(e).Text({ children: [`engine row ${e.props.tool}`] }))
  on('ui.render', { component: 'ToolResult' }, ($$, e) => $$.ui.resolve(e).Text({ children: [`engine result ${e.props.tool}`] }))
  on('ui.render', { component: 'ToolGroup' }, ($$, e) => {
    seen.expanded = e.props.isExpanded
    return $$.ui.resolve(e).Text({ children: ['engine group'] })
  })
  on('ui.render', { component: 'CodeBlock' }, ($$, e) => $$.ui.resolve(e).Code({ source: e.props.source, language: e.props.language }))
  on('ui.render', { component: 'AssistantMessage' }, ($$, e) => $$.ui.resolve(e).Markdown({ text: e.props.text }))
  on('ui.render', { component: 'InfoNotice' }, ($$, e) => $$.ui.resolve(e).Text({ children: [`engine notice ${e.props.text}`] }))
  on('ui.render', { component: 'Spinner' }, ($$, e) => $$.ui.resolve(e).Text({ children: [`${e.props.message ?? e.props.word}`] }))
  await $.session.start({ cwd: '/repo' })
}

// A finished call: it ran (1.5 s) under this id, so its time is known to the row.
async function ran($, id: string) {
  await $.tool.call({ tool: 'Bash', input: { command: 'ls' }, tool_use_id: id } as never)
}

const draw = ($, surface, component: string, props: object, id = 'tu1') =>
  $.ui.mount({ plugin: 'hud', surface, component, requestId: id, props: { tool_use_id: id, ...props } } as never)

const text = (ui, t: string | RegExp) => ui.find({ type: 'Text', text: t })

// Nothing at all drawn: no Text, no Code, no Markdown.
async function blank(ui) {
  for (const type of ['Text', 'Code', 'Markdown']) expect((await ui.findAll({ type })).length).toBe(0)
}

// Tool cards.

test('a finished Bash call is a framed card on the terminal and the engine row on the desktop', async ($, on) => {
  await setup($, on)
  await ran($, 'tu1')
  for (const surface of SURFACES) {
    const ui = await draw($, surface, 'ToolUse', BASH)
    if (surface === 'terminal') {
      expect(await text(ui, '╭───')).toBeDefined()
      expect(await text(ui, 'List src')).toBeDefined()
      expect(await text(ui, / ls -la src/)).toBeDefined()
      expect(await text(ui, 'Output')).toBeDefined()
      expect(await text(ui, 'alpha')).toBeDefined()
      expect(await text(ui, /⏱ 1\.5s/)).toBeDefined()
      expect(await text(ui, /engine row/)).toBeUndefined()
    } else {
      expect(await text(ui, 'engine row Bash')).toBeDefined()
      expect(await text(ui, '╭───')).toBeUndefined()
    }
    await ui.unmount()
  }
})

test('a card is drawn at the width of its row, edge to edge', async ($, on) => {
  await setup($, on)
  const ui = await $.ui.mount({
    plugin: 'hud', surface: 'terminal', component: 'ToolUse', requestId: 'tu1', viewport: { columns: 40, rows: 24 },
    props: { tool_use_id: 'tu1', ...BASH },
  } as never)
  const first = (await ui.findAll({ type: 'Text' }))[0]
  const line = String(first?.text)
  expect(line.startsWith('╭───')).toBe(true)
  expect(line.endsWith('╮')).toBe(true)
  expect(line.length).toBe(40)
  await ui.unmount()
})

test('with cards on the ToolResult of a drawn card draws nothing on the terminal; the engine draws it on the desktop', async ($, on) => {
  await setup($, on)
  await (await draw($, 'terminal', 'ToolUse', BASH)).unmount()
  for (const surface of SURFACES) {
    const ui = await draw($, surface, 'ToolResult', { tool: 'Bash', output: BASH_OUT, isErrored: false })
    if (surface === 'terminal') await blank(ui)
    else expect(await text(ui, 'engine result Bash')).toBeDefined()
    await ui.unmount()
  }
})

test('toolCards: false leaves the ToolResult and the tool row to the engine', { options: { toolCards: false } }, async ($, on) => {
  await setup($, on)
  await ran($, 'tu1')
  for (const surface of SURFACES) {
    let ui = await draw($, surface, 'ToolResult', { tool: 'Bash', output: BASH_OUT, isErrored: false })
    expect(await text(ui, 'engine result Bash')).toBeDefined()
    await ui.unmount()
    // Today's row: the engine's, with hud's icon in front and the call time after it.
    ui = await draw($, surface, 'ToolUse', BASH)
    expect(await text(ui, 'engine row Bash')).toBeDefined()
    expect(await text(ui, /1\.5s/)).toBeDefined()
    expect(await text(ui, '╭───')).toBeUndefined()
    await ui.unmount()
  }
})

test('an Edit card draws the gutter diff rows on the terminal and the engine row on the desktop', async ($, on) => {
  await setup($, on)
  for (const surface of SURFACES) {
    const ui = await draw($, surface, 'ToolUse', EDIT)
    if (surface === 'terminal') {
      expect(await text(ui, '  -2')).toBeDefined()
      expect(await text(ui, '   +')).toBeDefined()
      expect(await text(ui, /Edit: .*src\/app\.ts/)).toBeDefined()
      expect(await ui.find({ type: 'Code' })).toBeUndefined()
    } else {
      expect(await text(ui, 'engine row Edit')).toBeDefined()
      expect(await text(ui, '  -2')).toBeUndefined()
    }
    await ui.unmount()
  }
})

test('diffGutter: false hands the diff to the engine as a Code element', { options: { diffGutter: false } }, async ($, on) => {
  await setup($, on)
  const ui = await draw($, 'terminal', 'ToolUse', EDIT)
  const code = await ui.find({ type: 'Code' })
  expect(code).toBeDefined()
  expect(code?.props.format).toBe('diff')
  expect(code?.props.source).toMatch(/^@@ -1,3 \+1,3 @@\n keep\n-old\n\+ {2}new\n tail$/)
  expect(await text(ui, '  -2')).toBeUndefined()
  await ui.unmount()
})

test('a Read is one compact row with its path under the session as <repo> › path', async ($, on) => {
  await setup($, on)
  for (const surface of SURFACES) {
    const ui = await draw($, surface, 'ToolUse', READ)
    if (surface === 'terminal') {
      expect(await text(ui, /✓ Read repo › src\/app\.ts/)).toBeDefined()
      expect(await text(ui, '╭───')).toBeUndefined()
    } else {
      expect(await text(ui, 'engine row Read')).toBeDefined()
    }
    await ui.unmount()
  }
})

test('toolHeaders: false gives the generic card header in place of the per-tool one', { options: { toolHeaders: false } }, async ($, on) => {
  await setup($, on)
  const ui = await draw($, 'terminal', 'ToolUse', READ)
  expect(await text(ui, /✓ Read src\/app\.ts/)).toBeUndefined()
  expect(await text(ui, '╭───')).toBeDefined()
  await ui.unmount()
})

test('toolGlyphs: none draws no glyph', { options: { toolGlyphs: 'none' } }, async ($, on) => {
  await setup($, on)
  const ui = await draw($, 'terminal', 'ToolUse', READ)
  expect(await text(ui, /Read repo › src\/app\.ts/)).toBeDefined()
  expect(await text(ui, /[✓✗⋯⊘]/)).toBeUndefined()
  await ui.unmount()
})

test('toolCardBorder: double draws the card with double lines', { options: { toolCardBorder: 'double' } }, async ($, on) => {
  await setup($, on)
  const ui = await draw($, 'terminal', 'ToolUse', BASH)
  expect(await text(ui, '╔═══')).toBeDefined()
  expect(await text(ui, '╭───')).toBeUndefined()
  await ui.unmount()
})

// OMP parity: neutral fail frame, the command row, the timeout and short paths.
// The colour of the innermost Text that holds the text: a row is a Text of span Texts.
async function colourOf(ui, t: string | RegExp) {
  const all = await ui.findAll({ type: 'Text', text: t })
  return all.at(-1)?.props.color
}

const FAILED = {
  ...BASH,
  input: { command: 'make validate 2>&1 | grep -B2 "ERROR" | head -20', description: 'Validate', timeout: 60000 },
  output: 'Exit code 2\nboom',
  isErrored: true,
}

test('a failed Bash card keeps a neutral frame; the mark, the exit and the error are red', async ($, on) => {
  await setup($, on)
  await ran($, 'tu1')
  const ui = await draw($, 'terminal', 'ToolUse', FAILED)
  expect(await colourOf(ui, /^╭─── $/)).toBe('inactive')
  expect(await colourOf(ui, /^✗$/)).toBe('error')
  expect(await text(ui, /make validate \+err → grep -B2 "ERROR" ↑ first 20/)).toBeDefined()
  expect(await colourOf(ui, /^exit 2 · 1\.5s$/)).toBe('error')
  expect(await text(ui, '⏱ 1.5s/1m')).toBeDefined()
  await ui.unmount()
})

test('toolCardColors: false keeps the 0.17.0 subtle frame', { options: { toolCardColors: false } }, async ($, on) => {
  await setup($, on)
  await ran($, 'tu1')
  const ui = await draw($, 'terminal', 'ToolUse', FAILED)
  expect(await colourOf(ui, /^╭─── $/)).toBe('subtle')
  await ui.unmount()
})

test("toolCardFailFrame: 'state' draws a failed card's frame in the error tone, without a mark", { options: { toolCardFailFrame: 'state' } }, async ($, on) => {
  await setup($, on)
  await ran($, 'tu1')
  const ui = await draw($, 'terminal', 'ToolUse', FAILED)
  expect(await colourOf(ui, /^╭─── $/)).toBe('error')
  expect(await text(ui, '✗')).toBeUndefined()
  await ui.unmount()
})

test('toolCommandMeta: false draws the command as written', { options: { toolCommandMeta: false } }, async ($, on) => {
  await setup($, on)
  await ran($, 'tu1')
  const ui = await draw($, 'terminal', 'ToolUse', FAILED)
  expect(await text(ui, /make validate 2>&1 \| grep -B2 "ERROR" \| head -20/)).toBeDefined()
  expect(await text(ui, /\+err|exit 2/)).toBeUndefined()
  await ui.unmount()
})

test('toolCardTimeout: false shows the elapsed time alone', { options: { toolCardTimeout: false } }, async ($, on) => {
  await setup($, on)
  await ran($, 'tu1')
  const ui = await draw($, 'terminal', 'ToolUse', FAILED)
  expect(await text(ui, '⏱ 1.5s')).toBeDefined()
  expect(await text(ui, /⏱ 1\.5s\//)).toBeUndefined()
  await ui.unmount()
})

test('a path under the session is drawn as <repo> › path', async ($, on) => {
  await setup($, on)
  const ui = await draw($, 'terminal', 'ToolUse', READ)
  expect(await text(ui, 'repo › src/')).toBeDefined()
  expect(await text(ui, 'app.ts')).toBeDefined()
  await ui.unmount()
})

test('toolPathStyle: relative keeps the path relative to the session', { options: { toolPathStyle: 'relative' } }, async ($, on) => {
  await setup($, on)
  const ui = await draw($, 'terminal', 'ToolUse', READ)
  expect(await text(ui, ' src/app.ts')).toBeDefined()
  expect(await text(ui, /›/)).toBeUndefined()
  await ui.unmount()
})

test('a long path in a narrow card keeps its file name', async ($, on) => {
  await setup($, on)
  const path = '/repo/plugins/hud/core/cards/some/deeper/folder/structure/file-with-a-name.ts'
  const ui = await $.ui.mount({
    plugin: 'hud', surface: 'terminal', component: 'ToolUse', requestId: 'tu1', viewport: { columns: 50, rows: 24 },
    props: { tool_use_id: 'tu1', ...EDIT, input: { ...EDIT.input, file_path: path }, output: { ...EDIT.output, filePath: path } },
  } as never)
  expect(await text(ui, 'file-with-a-name.ts')).toBeDefined()
  await ui.unmount()
})

// Tool detail.

test("toolDetail: 'concise' draws one row per call on the terminal", { options: { toolDetail: 'concise' } }, async ($, on) => {
  await setup($, on)
  await ran($, 'tu1')
  for (const surface of SURFACES) {
    const ui = await draw($, surface, 'ToolUse', BASH)
    if (surface === 'terminal') {
      expect(await text(ui, / · /)).toBeDefined()
      expect(await text(ui, 'Bash')).toBeDefined()
      expect(await text(ui, /ls -la src/)).toBeDefined()
      expect(await text(ui, '╭───')).toBeUndefined()
      expect((await ui.findAll({ type: 'Box' })).length).toBe(0)
    } else {
      expect(await text(ui, 'engine row Bash')).toBeDefined()
    }
    await ui.unmount()
  }
})

test("toolDetail: 'concise' hides the result block", { options: { toolDetail: 'concise' } }, async ($, on) => {
  await setup($, on)
  for (const surface of SURFACES) {
    const ui = await draw($, surface, 'ToolResult', { tool: 'Bash', output: BASH_OUT, isErrored: false })
    if (surface === 'terminal') await blank(ui)
    else expect(await text(ui, 'engine result Bash')).toBeDefined()
    await ui.unmount()
  }
})

test("toolDetail: 'hidden' draws nothing for an ok call and a concise row for an errored one", { options: { toolDetail: 'hidden' } }, async ($, on) => {
  await setup($, on)
  for (const surface of SURFACES) {
    let ui = await draw($, surface, 'ToolUse', BASH)
    if (surface === 'terminal') await blank(ui)
    else expect(await text(ui, 'engine row Bash')).toBeDefined()
    await ui.unmount()
    ui = await draw($, surface, 'ToolUse', { ...BASH, isErrored: true, output: 'boom' })
    if (surface === 'terminal') {
      expect(await text(ui, /ls -la src/)).toBeDefined()
      expect(await text(ui, '╭───')).toBeUndefined()
    } else {
      expect(await text(ui, 'engine row Bash')).toBeDefined()
    }
    await ui.unmount()
  }
})

test('/tools concise, then /tools reset, switch the level for the session', async ($, on) => {
  await setup($, on)
  const level = async () => {
    const ui = await draw($, 'terminal', 'ToolUse', BASH)
    const card = (await text(ui, '╭───')) !== undefined
    const concise = (await text(ui, / · /)) !== undefined
    await ui.unmount()
    return card ? 'card' : concise ? 'concise' : 'other'
  }
  expect(await level()).toBe('card')
  expect((await $.command.run({ command: 'tools', args: 'concise' })).text).toMatch(/concise for this session/)
  expect(await level()).toBe('concise')
  expect((await $.command.run({ command: 'tools', args: 'reset' })).text).toMatch(/detailed \(setting\)/)
  expect(await level()).toBe('card')
  expect((await $.command.run({ command: 'tools', args: 'nonsense' })).text).toMatch(/^Usage: \/tools/)
})

const GROUP = { calls: [{ tool: 'Read', input: READ.input, isRunning: false, isErrored: false, isInterrupted: false }], isActive: false, isExpanded: false, isCallsOnly: true }

test('with cards on a ToolGroup is unfolded on the terminal', async ($, on) => {
  const seen: { expanded?: boolean } = {}
  await setup($, on, seen)
  const ui = await draw($, 'terminal', 'ToolGroup', GROUP)
  expect(seen.expanded).toBe(true)
  await ui.unmount()
})

test('with cards on a ToolGroup is passed as is on the desktop', async ($, on) => {
  const seen: { expanded?: boolean } = {}
  await setup($, on, seen)
  const ui = await draw($, 'desktop', 'ToolGroup', GROUP)
  expect(seen.expanded).toBe(false)
  await ui.unmount()
})

test('toolCards: false passes a ToolGroup on as the engine has it', { options: { toolCards: false } }, async ($, on) => {
  const seen: { expanded?: boolean } = {}
  await setup($, on, seen)
  const ui = await draw($, 'terminal', 'ToolGroup', GROUP)
  expect(seen.expanded).toBe(false)
  await ui.unmount()
})

test("toolDetail: 'grouped' leaves the rows, results and groups to the engine, with no cards", { options: { toolDetail: 'grouped' } }, async ($, on) => {
  const seen: { expanded?: boolean } = {}
  await setup($, on, seen)
  await ran($, 'tu1')
  const row = await draw($, 'terminal', 'ToolUse', BASH)
  expect(await text(row, /engine row Bash/)).toBeDefined()
  expect(await text(row, '╭───')).toBeUndefined()
  await row.unmount()
  const result = await draw($, 'terminal', 'ToolResult', BASH)
  expect(await text(result, 'engine result Bash')).toBeDefined()
  await result.unmount()
  const group = await draw($, 'terminal', 'ToolGroup', GROUP)
  expect(seen.expanded).toBe(false)
  await group.unmount()
})

test('/tools grouped turns the cards off for the session and /tools reset brings them back', async ($, on) => {
  const seen: { expanded?: boolean } = {}
  await setup($, on, seen)
  const card = async () => {
    const ui = await draw($, 'terminal', 'ToolUse', BASH)
    const drawn = (await text(ui, '╭───')) !== undefined
    await ui.unmount()
    return drawn
  }
  expect(await card()).toBe(true)
  expect((await $.command.run({ command: 'tools', args: 'grouped' })).text).toMatch(/grouped for this session/)
  expect(await card()).toBe(false)
  const group = await draw($, 'terminal', 'ToolGroup', GROUP)
  expect(seen.expanded).toBe(false)
  await group.unmount()
  expect((await $.command.run({ command: 'tools', args: 'reset' })).text).toMatch(/detailed \(setting\)/)
  expect(await card()).toBe(true)
  expect((await $.command.run({ command: 'tools', args: 'nonsense' })).text).toBe('Usage: /tools grouped|detailed|concise|hidden|reset')
})

// The focus view: the engine draws a whole turn as one ToolGroup summary line, which hud leaves alone.
const FOCUS_GROUP = {
  calls: [
    { tool: 'Read', input: READ.input, isRunning: false, isErrored: false, isInterrupted: false },
    { tool: 'Edit', input: EDIT.input, isRunning: false, isErrored: false, isInterrupted: false },
    { tool: 'Bash', input: BASH.input, isRunning: false, isErrored: true, isInterrupted: false },
    { tool: 'Grep', input: { pattern: 'x' }, isRunning: false, isErrored: false, isInterrupted: false },
    { tool: 'Edit', input: EDIT.input, isRunning: false, isErrored: false, isInterrupted: false },
  ],
  isActive: false,
  isExpanded: false,
  isCallsOnly: false,
}

for (const options of [{}, { toolDetail: 'concise' }, { toolDetail: 'hidden' }]) {
  test(`viewMode focus leaves the turn's group to the engine (${JSON.stringify(options)})`, { options }, async ($, on) => {
    const seen: { expanded?: boolean; settings?: Record<string, unknown> } = { settings: { viewMode: 'focus' } }
    await setup($, on, seen)
    const ui = await draw($, 'terminal', 'ToolGroup', FOCUS_GROUP)
    expect(seen.expanded).toBe(false)
    expect(await text(ui, 'engine group')).toBeDefined()
    await ui.unmount()
  })
}

// The setting is read once: a /focus toggle in the session is not seen. viewMode focus with the view toggled off: groups
// stay the engine's, and a call drawn on its own (an Edit) is still a card.
test('viewMode focus still draws a standalone Edit as a card', async ($, on) => {
  await setup($, on, { settings: { viewMode: 'focus' } })
  const ui = await draw($, 'terminal', 'ToolUse', EDIT)
  expect(await text(ui, /^╭───/)).toBeDefined()
  await ui.unmount()
})

// viewMode unset with the view toggled to focus: hud cannot tell, so the turn's group unfolds.
test('viewMode unset unfolds even a focus-shaped group', async ($, on) => {
  const seen: { expanded?: boolean } = {}
  await setup($, on, seen)
  const ui = await draw($, 'terminal', 'ToolGroup', FOCUS_GROUP)
  expect(seen.expanded).toBe(true)
  await ui.unmount()
})

for (const viewMode of [undefined, 'default', 'verbose']) {
  test(`viewMode ${String(viewMode)} still unfolds a read group into cards`, async ($, on) => {
    const seen: { expanded?: boolean; settings?: Record<string, unknown> } = { settings: viewMode ? { viewMode } : {} }
    await setup($, on, seen)
    const ui = await draw($, 'terminal', 'ToolGroup', GROUP)
    expect(seen.expanded).toBe(true)
    await ui.unmount()
  })
}

// Markdown, the code frame and notices.

const REPLY = '# Title\n\n## Sub\n\n- item\n\n> quote\n\nplain words'
const FENCED = 'Before.\n\n```ts\nconst a = 1\n```\n\nAfter.'
const reply = ($, text: string, surface = 'terminal') =>
  $.ui.mount({ plugin: 'hud', surface, component: 'AssistantMessage', props: { text, isFirstOfReply: true } } as never)

test('a reply draws its headings, list items and quotes as rows of its own', async ($, on) => {
  await setup($, on)
  const ui = await reply($, REPLY)
  expect(await text(ui, 'Title')).toBeDefined()
  expect(await text(ui, 'Sub')).toBeDefined()
  expect(await text(ui, 'item')).toBeDefined()
  expect(await text(ui, 'quote')).toBeDefined()
  expect(await text(ui, '- ')).toBeDefined()
  expect(await text(ui, /#/)).toBeUndefined() // the heading marks are not drawn
  expect(await ui.find({ type: 'Markdown', text: /Title/ })).toBeUndefined()
  await ui.unmount()
})

test('markdown: false leaves a plain reply to the engine exactly as before', { options: { markdown: false } }, async ($, on) => {
  await setup($, on)
  const ui = await reply($, REPLY)
  expect(await ui.find({ type: 'Markdown', text: REPLY })).toBeDefined()
  expect((await ui.findAll({ type: 'Text' })).length).toBe(0)
  await ui.unmount()
})

test('a fenced block in a styled reply is drawn between hairlines, with the engine code between', async ($, on) => {
  await setup($, on)
  const ui = await reply($, FENCED)
  expect(await text(ui, /^╌╌ ts ╌+$/)).toBeDefined()
  expect(await text(ui, /^╌+$/)).toBeDefined()
  const code = await ui.find({ type: 'Code' })
  expect(code?.props.source).toBe('const a = 1')
  expect(code?.props.language).toBe('ts')
  expect(await ui.find({ type: 'Markdown', text: /```/ })).toBeUndefined()
  await ui.unmount()
})

test('codeFrame: false keeps the fence in Markdown inside a styled reply', { options: { codeFrame: false } }, async ($, on) => {
  await setup($, on)
  const ui = await reply($, FENCED)
  expect(await text(ui, /╌╌/)).toBeUndefined()
  expect(await ui.find({ type: 'Markdown', text: /```ts\nconst a = 1\n```/ })).toBeDefined()
  expect(await ui.find({ type: 'Code' })).toBeUndefined()
  await ui.unmount()
})

const BLOCK = { language: 'ts', source: 'const a = 1', isClosed: true }

const block = ($, surface, props) => $.ui.mount({ plugin: 'hud', surface, component: 'CodeBlock', props } as never)

test('a closed CodeBlock is framed by hairlines above and below the engine block', async ($, on) => {
  await setup($, on)
  for (const surface of SURFACES) {
    const ui = await block($, surface, BLOCK)
    expect((await ui.find({ type: 'Code' }))?.props.source).toBe('const a = 1')
    if (surface === 'terminal') {
      expect(await text(ui, /^╌╌ ts ╌+$/)).toBeDefined()
      expect(await text(ui, /^╌+$/)).toBeDefined()
    } else {
      expect(await text(ui, /╌/)).toBeUndefined()
    }
    await ui.unmount()
  }
})

test('toolGlyphs: none draws the hairlines with -', { options: { toolGlyphs: 'none' } }, async ($, on) => {
  await setup($, on)
  const ui = await block($, 'terminal', BLOCK)
  expect(await text(ui, /^-- ts -+$/)).toBeDefined()
  expect(await text(ui, /^-+$/)).toBeDefined()
  expect(await text(ui, /╌/)).toBeUndefined()
  await ui.unmount()
})

test('an open CodeBlock is passed on', async ($, on) => {
  await setup($, on)
  const ui = await block($, 'terminal', { ...BLOCK, source: '', isClosed: false })
  expect(await ui.find({ type: 'Code' })).toBeDefined()
  expect(await text(ui, /╌/)).toBeUndefined()
  await ui.unmount()
})

test('codeFrame: false passes a closed CodeBlock on', { options: { codeFrame: false } }, async ($, on) => {
  await setup($, on)
  const ui = await block($, 'terminal', BLOCK)
  expect(await ui.find({ type: 'Code' })).toBeDefined()
  expect(await text(ui, /╌/)).toBeUndefined()
  await ui.unmount()
})

const notice = ($, surface) => $.ui.mount({ plugin: 'hud', surface, component: 'InfoNotice', props: { text: 'Warning: x', command: null } } as never)

test('an InfoNotice reading "Warning: x" draws the label and the text on the terminal', async ($, on) => {
  await setup($, on)
  for (const surface of SURFACES) {
    const ui = await notice($, surface)
    if (surface === 'terminal') {
      expect(await text(ui, 'Warning: ')).toBeDefined()
      expect(await text(ui, 'x')).toBeDefined()
      expect(await text(ui, /engine notice/)).toBeUndefined()
    } else {
      expect(await text(ui, 'engine notice Warning: x')).toBeDefined()
    }
    await ui.unmount()
  }
})

test('notices: false passes an InfoNotice on', { options: { notices: false } }, async ($, on) => {
  await setup($, on)
  const ui = await notice($, 'terminal')
  expect(await text(ui, 'engine notice Warning: x')).toBeDefined()
  await ui.unmount()
})

// The spinner: while a tool runs it names the tool, unless the setting leaves the engine's message.

const SPINNER = { word: 'Sauteing', message: null, suffix: '…', mode: 'tool-use' }

async function spinnerWhileRunning($, on): Promise<{ named: boolean; engine: boolean }> {
  let named = false
  let engine = false
  // The engine's own call: its hook sees the spinner as a running tool draws it.
  await setup($, on, {
    during: async () => {
      const ui = await $.ui.mount({ plugin: 'hud', surface: 'terminal', component: 'Spinner', props: SPINNER } as never)
      named = (await text(ui, /Running/)) !== undefined
      engine = (await text(ui, 'Sauteing')) !== undefined
      await ui.unmount()
    },
  })
  await $.tool.call({ tool: 'Bash', input: { command: 'ls' }, tool_use_id: 'tu9' } as never)
  return { named, engine }
}

test('the spinner names the running tool by default', async ($, on) => {
  expect(await spinnerWhileRunning($, on)).toEqual({ named: true, engine: false })
})

test("spinner: 'native' leaves the engine's message while a tool runs", { options: { spinner: 'native' } }, async ($, on) => {
  expect(await spinnerWhileRunning($, on)).toEqual({ named: false, engine: true })
})

test('when no card was drawn for a call, its output still shows', async ($, on) => {
  await setup($, on)
  // A title with an escape character: the card draws it cleaned, and the call output shows in one place at least.
  const call = await draw($, 'terminal', 'ToolUse', { ...BASH, input: { command: 'ls', description: 'List \x1b[1m src' } })
  const inCard = (await text(call, 'alpha')) !== undefined
  await call.unmount()
  const result = await draw($, 'terminal', 'ToolResult', { tool: 'Bash', output: BASH_OUT, isErrored: false }, 'tu-other')
  expect(await text(result, 'engine result Bash')).toBeDefined()
  await result.unmount()
  expect(inCard).toBe(true)
})

test("toolDetail 'hidden' keeps a tool group that holds a failed call", { options: { toolDetail: 'hidden' } }, async ($, on) => {
  await setup($, on)
  const failed = { ...GROUP, calls: [{ ...GROUP.calls[0], isErrored: true }] }
  const ui = await draw($, 'terminal', 'ToolGroup', failed)
  const drawn = (await text(ui, 'engine group')) !== undefined
  await ui.unmount()
  expect(drawn).toBe(true)
})

// The documented monochrome switches (docs/hud.md, Reply rewrites): colour false or NO_COLOR hand the engine plain
// markdown. The default markdown look draws its own coloured rows instead.
const monochrome = async (ui) => {
  expect(await ui.find({ type: 'Markdown', text: /Title/ })).toBeDefined()
  expect((await ui.findAll({ type: 'Text' })).filter((t) => t.props.color !== undefined)).toEqual([])
}

test('colour false keeps the reply plain with markdown on', { options: { colour: false } }, async ($, on) => {
  await setup($, on)
  const ui = await reply($, REPLY)
  try {
    await monochrome(ui)
  } finally {
    await ui.unmount()
  }
})

test('NO_COLOR keeps the reply plain with markdown on', async ($, on) => {
  await setup($, on, { env: { NO_COLOR: '1' } })
  const ui = await reply($, REPLY)
  try {
    await monochrome(ui)
  } finally {
    await ui.unmount()
  }
})

// A Bash output holding a C1 control character (U+0085) is cleaned out of the card's rows, so the engine accepts the
// card and its output shows; were the card refused, the ToolResult would draw the output instead.
test('a card with a C1 control in its output still leaves the call output on screen', async ($, on) => {
  await setup($, on)
  const call = await draw($, 'terminal', 'ToolUse', { ...BASH, output: { ...BASH_OUT, stdout: 'alpha\u0085x\nbeta' } })
  const inCard = (await text(call, /alpha/)) !== undefined
  await call.unmount()
  const result = await draw($, 'terminal', 'ToolResult', { tool: 'Bash', output: BASH_OUT, isErrored: false })
  const inResult = (await text(result, 'engine result Bash')) !== undefined
  await result.unmount()
  expect(inCard || inResult).toBe(true)
})

// Every look feature off: each component the look takes over reaches the engine as before (the tool row keeps hud's
// existing icon and time decoration, the group stays folded, the reply is the engine's markdown).
const ALL_OFF = { toolCards: false, toolDetail: 'detailed', markdown: false, codeFrame: false, notices: false, spinner: 'tool' }
test('with every look feature off each component draws as before', { options: ALL_OFF }, async ($, on) => {
  const seen: { expanded?: boolean } = {}
  await setup($, on, seen)
  await ran($, 'tu1')
  let ui = await draw($, 'terminal', 'ToolUse', BASH)
  expect(await text(ui, 'engine row Bash')).toBeDefined()
  expect(await text(ui, /1\.5s/)).toBeDefined()
  await ui.unmount()
  ui = await draw($, 'terminal', 'ToolResult', { tool: 'Bash', output: BASH_OUT, isErrored: false })
  expect(await text(ui, 'engine result Bash')).toBeDefined()
  await ui.unmount()
  ui = await draw($, 'terminal', 'ToolGroup', GROUP)
  expect(seen.expanded).toBe(false)
  await ui.unmount()
  ui = await reply($, REPLY)
  expect(await ui.find({ type: 'Markdown', text: REPLY })).toBeDefined()
  expect((await ui.findAll({ type: 'Text' })).length).toBe(0)
  await ui.unmount()
  ui = await notice($, 'terminal')
  expect(await text(ui, 'engine notice Warning: x')).toBeDefined()
  await ui.unmount()
  const code = await block($, 'terminal', BLOCK)
  expect(await text(code, /╌/)).toBeUndefined()
  await code.unmount()
})

test('toolOutputColor draws a command\'s own colours in the card, mapped to the 16 ANSI colours', async ($, on) => {
  await setup($, on)
  await ran($, 'tu1')
  // The last word asks for the shipped theme's finished-card fill (#181825): it maps to ANSI black, never the fill.
  const stdout = '\x1b[31mred\x1b[0m \x1b[38;5;208morange\x1b[0m \x1b[38;2;137;180;250mblue\x1b[0m \x1b[38;2;24;24;37mfill\x1b[0m'
  const ui = await draw($, 'terminal', 'ToolUse', { ...BASH, output: { ...BASH_OUT, stdout } })
  expect(await text(ui, /engine row/)).toBeUndefined()
  expect(await colourOf(ui, /^red$/)).toBe('ansi256(1)')
  expect(await colourOf(ui, /^orange$/)).toBe('ansi256(3)')
  expect(await colourOf(ui, /^blue$/)).toBe('ansi256(12)')
  expect(await colourOf(ui, /^fill$/)).toBe('ansi256(0)')
  await ui.unmount()
})

test('toolOutputColor full keeps 256-colour and truecolor values', { options: { toolOutputColor: 'full' } }, async ($, on) => {
  await setup($, on)
  await ran($, 'tu1')
  const stdout = '\x1b[31mred\x1b[0m \x1b[38;5;208morange\x1b[0m \x1b[38;2;137;180;250mblue\x1b[0m'
  const ui = await draw($, 'terminal', 'ToolUse', { ...BASH, output: { ...BASH_OUT, stdout } })
  expect(await colourOf(ui, /^red$/)).toBe('ansi256(1)')
  expect(await colourOf(ui, /^orange$/)).toBe('ansi256(208)')
  expect(await colourOf(ui, /^blue$/)).toBe('#89b4fa')
  await ui.unmount()
})

// The monochrome switches (colour false, NO_COLOR) strip a command's own colours; the card keeps its theme tones.
const COLOURED = '\x1b[31mred\x1b[0m \x1b[38;5;208morange\x1b[0m \x1b[38;2;137;180;250mblue\x1b[0m'
const noRawColour = async ($) => {
  await ran($, 'tu1')
  const ui = await draw($, 'terminal', 'ToolUse', { ...BASH, output: { ...BASH_OUT, stdout: COLOURED } })
  expect(await text(ui, /engine row/)).toBeUndefined()
  for (const word of [/^red$/, /^orange$/, /^blue$/]) {
    const c = await colourOf(ui, word)
    expect(c === undefined || !/^(ansi256\(|#)/.test(c)).toBe(true)
  }
  await ui.unmount()
}

test('toolOutputColor stands down with colour false', { options: { colour: false } }, async ($, on) => {
  await setup($, on)
  await noRawColour($)
})

test('toolOutputColor stands down under NO_COLOR', async ($, on) => {
  await setup($, on, { env: { NO_COLOR: '1' } })
  await noRawColour($)
})
