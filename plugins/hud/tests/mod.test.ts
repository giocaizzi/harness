import { expect, mock, test } from 'claude-code/testing'

const usage = (percent: number) => ({
  value: {
    startedAt: 0,
    context: { tokens: 0, window: 1000000, percent: 12 },
    rateLimits: [{ kind: 'five_hour', percentUsed: percent, resetsAt: '2030-01-01T00:00:00Z' }],
  },
})

const BAND = {
  component: 'AbovePrompt',
  props: { hasSurvey: false, isWorking: false, maxRows: 10, bodyColumns: 80, scroll: { offset: 0, bodyRows: 10 }, view: {} },
} as const

// The engine's own band beneath the plugins: draws nothing of its own.

const bottom = (on) => on('ui.render', { component: 'AbovePrompt' }, ($, e) => $.ui.resolve(e).Box({ children: [] }))

const usageWith = (ctx: number, five: number) => ({
  value: { startedAt: 0, context: { tokens: 0, window: 1000000, percent: ctx }, rateLimits: [{ kind: 'five_hour', percentUsed: five, resetsAt: '2030-01-01T00:00:00Z' }] },
})

const turn = (read: number, create: number, input: number) => ({
  answer: 'ok',
  durationMs: 1,
  isAborted: false,
  turnId: 't',
  reason: 'answer' as const,
  usage: { model: 'm', input_tokens: input, output_tokens: 1, cache_read_input_tokens: read, cache_creation_input_tokens: create },
})

test('the band draws its line under what plugins beneath draw', async ($, on) => {
  mock.clock(on)
  on('session.usage', () => usage(10))
  on('ui.render', { component: 'AbovePrompt' }, ($$, e) => {
    const { Text } = $$.ui.resolve(e)
    return Text({ children: ['next steps: run make check'] })
  })
  on('turn.complete', () => ({ text: 'ok' }))
  await $.turn.complete(turn(900, 0, 100))
  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ plugin: 'hud', surface, ...BAND })
    expect(await ui.find({ type: 'Text', text: /\uf472 90%/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /ctx/ })).toBeUndefined() // the status line has it
    expect(await ui.find({ type: 'Text', text: /next steps/ })).toBeDefined()
    await ui.unmount()
  }
})

test('turn one: cache line without "cache cold"; the TTL counts down, then expires', async ($, on) => {
  const clock = mock.clock(on)
  on('session.usage', () => usage(10))
  on('settings.read', () => ({ value: { promptCacheTtl: '5m' } }))
  bottom(on)
  on('turn.complete', () => ({ text: 'ok' }))
  on('session.start', () => ({ cwd: '/r' }))
  on('command.register', () => ({ value: undefined }))
  await $.session.start({ cwd: '/r' })
  await $.turn.complete(turn(0, 900, 100))
  const ui = await $.ui.mount({ plugin: 'hud', surface: 'terminal', ...BAND })
  expect(await ui.find({ type: 'Text', text: /\uf520 5:00/ })).toBeDefined()
  await clock.advance(60_000)
  expect(await ui.find({ type: 'Text', text: /\uf520 4:00/ })).toBeDefined()
  await clock.advance(240_000)
  expect(await ui.find({ type: 'Text', text: /cache expired/ })).toBeDefined()
  await ui.unmount()
})

test('/clear forgets the last turn', async ($, on) => {
  mock.clock(on)
  on('session.usage', () => usage(10))
  on('session.end', (_$, e) => ({ sessionId: e.sessionId }))
  bottom(on)
  on('turn.complete', () => ({ text: 'ok' }))
  await $.turn.complete(turn(900, 0, 100))
  await $.session.end({ reason: 'clear', sessionId: 's', resume: { sessionId: 's' } })
  const ui = await $.ui.mount({ plugin: 'hud', surface: 'terminal', ...BAND })
  expect(await ui.find({ type: 'Text', text: /cache/ })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /\ue30d/ })).toBeUndefined() // nothing left to show
  await ui.unmount()
})

test('/weather opens a pane listing the turns', async ($, on) => {
  mock.clock(on)
  on('session.usage', () => usage(10))
  on('settings.read', () => ({ value: { promptCacheTtl: '5m' } }))
  on('turn.complete', () => ({ text: 'ok' }))
  on('session.start', () => ({ cwd: '/r' }))
  on('command.register', () => ({ value: undefined }))
  await $.session.start({ cwd: '/r' })
  await $.turn.complete(turn(900, 0, 100))
  await $.turn.complete(turn(100, 800, 100))
  const ui = await $.ui.mount({ plugin: 'hud', surface: 'terminal', component: 'Pane', requestId: 'weather', props: {} })
  expect(await ui.find({ type: 'Text', text: /turn 2 .* 12% {2}\uf472 10%/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /last turn: 100 in · 100 read · 800 written · 1 out/ })).toBeDefined()
  expect(await ui.find({ type: 'Button', text: /Close/ })).toBeDefined()
  await ui.unmount()
})

test('the pane shows the 5h window from the turns', async ($, on) => {
  mock.clock(on)
  on('session.usage', () => usageWith(10, 40))
  on('turn.complete', () => ({ text: 'ok' }))
  await $.turn.complete(turn(900, 0, 100))
  const ui = await $.ui.mount({ plugin: 'hud', surface: 'terminal', component: 'Pane', requestId: 'weather', props: {} })
  expect(await ui.find({ type: 'Text', text: /5h 40%/ })).toBeDefined()
  await ui.unmount()
})

test('the spinner names the running tool while it runs', async ($, on) => {
  mock.clock(on)
  on('ui.render', { component: 'Spinner' }, ($$, e) => $$.ui.resolve(e).Text({ children: [`${e.props.message ?? e.props.word}`] }))
  const SPINNER = { component: 'Spinner', props: { word: 'Sauteing', message: null, suffix: '…', mode: 'tool-use' } } as const
  let during = false
  on('tool.call', async () => {
    const ui = await $.ui.mount({ plugin: 'hud', surface: 'terminal', ...SPINNER })
    during = (await ui.find({ type: 'Text', text: /\uf489 Running/ })) !== undefined
    await ui.unmount()
    return { result: { stdout: '', stderr: '', interrupted: false } } as never
  })
  await $.tool.call({ tool: 'Bash', input: { command: 'ls' } } as never)
  expect(during).toBe(true)
  const after = await $.ui.mount({ plugin: 'hud', surface: 'terminal', ...SPINNER })
  expect(await after.find({ type: 'Text', text: /Sauteing/ })).toBeDefined()
  await after.unmount()
})

test('the band shows the PR with its checks and the unpushed work, in brackets', async ($, on) => {
  mock.clock(on)
  on('session.usage', () => usage(10))
  on('settings.read', () => ({ value: {} }))
  on('session.start', () => ({ cwd: '/r' }))
  on('command.register', () => ({ value: undefined }))
  on('process.run', (_$, e) => ({
    value: {
      exitCode: 0,
      stderr: '',
      isStdoutTruncated: false,
      isStderrTruncated: false,
      stdout: e.argv[1] === 'remote' ? 'git@github.com:o/r.git\n' : e.argv[0] === 'gh' ? JSON.stringify({ number: 56, url: 'https://github.com/o/r/pull/56', statusCheckRollup: [{ status: 'COMPLETED', conclusion: 'SUCCESS' }] }) : e.argv[1] === 'rev-list' ? '0\t2' : e.argv[1] === 'diff' ? ' 3 files changed, 12 insertions(+), 4 deletions(-)' : '?? new.txt\n',
    },
  }))
  bottom(on)
  on('turn.complete', () => ({ text: 'ok' }))
  await $.session.start({ cwd: '/r' })
  await $.turn.complete(turn(900, 0, 100))
  const ui = await $.ui.mount({ plugin: 'hud', surface: 'terminal', ...BAND })
  expect(await ui.find({ type: 'Link' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /\u2713 1\/1/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /~3 \+12 -4 \?1/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /\u21912/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^\[$/ })).toBeDefined()
  await ui.unmount()
})

test('the turn footer adds tokens, cache hit rate and cost after the engine line', async ($, on) => {
  mock.clock(on)
  let usd = 1
  on('session.usage', () => ({ value: { startedAt: 0, context: { tokens: 0, window: 1000000, percent: 12 }, rateLimits: [], cost: { usd } } }))
  on('turn.complete', () => ({ text: 'ok' }))
  on('ui.render', { component: 'TurnDuration' }, ($$, e) => $$.ui.resolve(e).Text({ children: [`${e.props.word} for 3s`] }))
  await $.turn.complete({ ...turn(900, 0, 100), durationMs: 1000 })
  usd = 1.25
  await $.turn.complete({ ...turn(9000, 1000, 0), durationMs: 3000 })
  const ui = await $.ui.mount({ plugin: 'hud', surface: 'terminal', component: 'TurnDuration', props: { word: 'Baked', durationMs: 3000 } })
  expect(await ui.find({ type: 'Text', text: /Baked for 3s/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /↑10\.0k ↓1 ↺90% \$0\.25/ })).toBeDefined()
  await ui.unmount()
})

test('a tool row gets a status icon, the edit size and the call time', { options: { toolCards: false } }, async ($, on) => {
  const clock = mock.clock(on)
  on('tool.call', async () => {
    await clock.advance(1500)
    return { result: { stdout: '', stderr: '', interrupted: false } } as never
  })
  on('ui.render', { component: 'ToolUse' }, ($$, e) => $$.ui.resolve(e).Text({ children: [`row ${e.props.tool}`] }))
  await $.tool.call({ tool: 'Bash', input: { command: 'ls' }, tool_use_id: 'tu1' } as never)
  const props = { tool_use_id: 'tu1', tool: 'Edit', input: { old_string: 'a\nb', new_string: 'a\nb\nc' }, isRunning: false, isErrored: false, isInterrupted: false }
  const ui = await $.ui.mount({ plugin: 'hud', surface: 'terminal', component: 'ToolUse', requestId: 'tu1', props })
  expect(await ui.find({ type: 'Text', text: /row Edit/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /\+3 -2 · 1\.5s/ })).toBeDefined()
  await ui.unmount()
})

const agent = (over: Record<string, unknown> = {}) => ({
  id: 'a1',
  description: 'find the bug',
  type: 'scout',
  status: 'running',
  kind: 'local_agent',
  taskStatus: 'running',
  label: 'Reading the code\nsecond line',
  startTime: 0,
  cwd: '/r',
  model: 'claude-haiku-4-5',
  tokenCount: 2500,
  tokenSamples: [100, 800, 2500],
  hasRow: true,
  ...over,
})

// The engine's own drawing beneath the plugins: the row's body and the status line's text, colours stripped.
const bare = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, '')
const drawRow = (on: Parameters<Parameters<typeof test>[1]>[1]) => on('ui.render', { component: 'AgentRow' }, ($$, e) => $$.ui.resolve(e).Text({ children: [bare(e.props.body ?? '')] }))
const drawStatus = (on: Parameters<Parameters<typeof test>[1]>[1]) => on('ui.render', { component: 'StatusLine' }, ($$, e) => $$.ui.resolve(e).Box({ flexDirection: 'column', children: (e.props.text ?? '').split('\n').map((l) => $$.ui.resolve(e).Text({ children: [bare(l)] })) }))

const ROW = (over: Record<string, unknown> = {}, props: Record<string, unknown> = {}) =>
  ({ plugin: 'hud', surface: 'terminal', component: 'AgentRow', requestId: 'a1', props: { ...agent(over), rowIds: ['a1'], columns: 100, ...props } }) as never


test('an agent row says the model, effort, tokens, tool calls and cost', async ($, on) => {
  const clock = mock.clock(on)
  drawRow(on)
  on('agent.list', () => ({ value: [agent({ lastRequest: { effort: 'high' }, cost: { usd: 0.456 } })] as never }))
  on('tool.call', () => ({ result: { stdout: '', stderr: '', interrupted: false } }) as never)
  await clock.advance(65_000)
  await $.tool.call({ tool: 'Bash', input: { command: 'ls' }, agentId: 'a1' } as never)
  await $.tool.call({ tool: 'Bash', input: { command: 'ls' }, agentId: 'a1' } as never)
  const ui = await $.ui.mount(ROW({ lastRequest: { effort: 'high' }, cost: { usd: 0.456 } }))
  expect(await ui.find({ type: 'Text', text: /scout {2}Reading the code/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /second line/ })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /Haiku 4\.5 · high · 1m 5s · ↓ 2\.5k tokens · 2 tools · \$0\.46/ })).toBeDefined()
  await ui.unmount()
})

test('an agent row says a waiting agent, and replaces a body the settings drew', async ($, on) => {
  mock.clock(on)
  drawRow(on)
  on('agent.list', () => ({ value: [agent({ status: 'waiting' })] as never }))
  const ui = await $.ui.mount(ROW({ status: 'waiting' }))
  expect(await ui.find({ type: 'Text', text: /Haiku 4\.5 · waiting · ↓ 2\.5k tokens/ })).toBeDefined()
  await ui.unmount()
  const drawn = await $.ui.mount(ROW({}, { body: 'from settings' }))
  expect(await drawn.find({ type: 'Text', text: 'from settings' })).toBeUndefined()
  expect(await drawn.find({ type: 'Text', text: /Haiku/ })).toBeDefined()
  await drawn.unmount()
})

test('an agent row still draws when the agent list is unavailable', async ($, on) => {
  mock.clock(on)
  drawRow(on)
  on('agent.list', () => {
    throw new Error('no list')
  })
  const ui = await $.ui.mount(ROW())
  expect(await ui.find({ type: 'Text', text: /scout {2}Reading the code/ })).toBeDefined()
  await ui.unmount()
})

const STATUS = { component: 'StatusLine', props: { text: null, isManaged: false, isWorking: false, maxRows: 2, columns: 100 } } as const

test('the status line is drawn from the session: model and effort, context, windows, cost and path', async ($, on) => {
  mock.clock(on)
  drawStatus(on)
  mock.env(on, { HOME: '/home/u' })
  on('session.model', () => ({ value: 'claude-opus-5-5' }))
  on('session.cwd', () => ({ value: '/home/u/r' }))
  on('session.usage', () => ({
    value: { startedAt: 0, context: { tokens: 0, window: 1000000, percent: 42 }, rateLimits: [{ kind: 'five_hour', percentUsed: 30, resetsAt: '2030-01-01T00:00:00Z' }], cost: { usd: 1.5 } },
  }))
  on('turn.step', async function* () {
    return { turnId: 't', index: 0, answer: '', toolUses: [] } as never
  })
  for await (const chunk of $.turn.step({ turnId: 't', index: 0, model: 'claude-opus-5-5', effort: 'high', messageCount: 1 } as never)) void chunk
  const ui = await $.ui.mount({ plugin: 'hud', surface: 'terminal', ...STATUS })
  expect(await ui.find({ type: 'Text', text: /Opus 5\.5 · high/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /42%/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /5h 30%/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /1\.50/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /~\/r/ })).toBeDefined()
  await ui.unmount()
})

test('managed settings or no room leave the status line to the engine; a settings command is replaced', async ($, on) => {
  mock.clock(on)
  drawStatus(on)
  on('session.model', () => ({ value: 'claude-opus-5-5' }))
  for (const props of [{ ...STATUS.props, isManaged: true }, { ...STATUS.props, maxRows: 0 }]) {
    const ui = await $.ui.mount({ plugin: 'hud', surface: 'terminal', component: 'StatusLine', props })
    expect(await ui.find({ type: 'Text', text: /Opus/ })).toBeUndefined()
    await ui.unmount()
  }
  const replaced = await $.ui.mount({ plugin: 'hud', surface: 'terminal', component: 'StatusLine', props: { ...STATUS.props, text: 'from settings' } })
  expect(await replaced.find({ type: 'Text', text: 'from settings' })).toBeUndefined()
  expect(await replaced.find({ type: 'Text', text: /Opus 5\.5/ })).toBeDefined()
  await replaced.unmount()
})

test('a failing usage source leaves the status line drawn from the rest', async ($, on) => {
  mock.clock(on)
  drawStatus(on)
  on('session.model', () => ({ value: 'claude-opus-5-5' }))
  on('session.usage', () => {
    throw new Error('no usage')
  })
  const ui = await $.ui.mount({ plugin: 'hud', surface: 'terminal', ...STATUS })
  expect(await ui.find({ type: 'Text', text: /Opus 5\.5/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /%/ })).toBeUndefined()
  await ui.unmount()
})

// `columns` is a top-level row's; a nested row's connector takes two a level (AgentRow.columns), so a child's
// body drawn `columns` wide is cut at the row's edge and loses the end of its right-hand facts (the cost).
test('a nested agent row fits the columns its connector leaves', async ($, on) => {
  mock.clock(on)
  let body = ''
  on('ui.render', { component: 'AgentRow' }, ($$, e) => {
    body = bare(e.props.body ?? '')
    return $$.ui.resolve(e).Text({ children: [body] })
  })
  const parent = agent({ id: 'p', type: 'driver' })
  const child = agent({ parentId: 'p', cost: { usd: 0.456 } })
  on('agent.list', () => ({ value: [parent, child] as never }))
  const ui = await $.ui.mount({ plugin: 'hud', surface: 'terminal', component: 'AgentRow', requestId: 'a1', props: { ...child, rowIds: ['p', 'a1'], columns: 80 } } as never)
  expect(body).toMatch(/\$0\.46$/)
  expect(body.length <= 78).toBe(true)
  await ui.unmount()
})

// A step on a model without effort carries none (TurnStepInput.effort); the line keeps the last model's level.
test('the status line drops the effort once the model takes none', async ($, on) => {
  mock.clock(on)
  drawStatus(on)
  let model = 'claude-opus-5-5'
  on('session.model', () => ({ value: model }))
  on('turn.step', async function* ($$, e) {
    return { turnId: e.turnId, index: e.index, answer: '', toolUses: [] } as never
  })
  for await (const chunk of $.turn.step({ turnId: 't', index: 0, model, effort: 'high', messageCount: 1 } as never)) void chunk
  model = 'claude-haiku-4-5'
  for await (const chunk of $.turn.step({ turnId: 't2', index: 0, model, messageCount: 1 } as never)) void chunk
  const ui = await $.ui.mount({ plugin: 'hud', surface: 'terminal', ...STATUS })
  expect(await ui.find({ type: 'Text', text: /Haiku 4\.5 · high/ })).toBeUndefined()
  await ui.unmount()
})

test('a sub-cent cost is hidden in an agent row', async ($, on) => {
  mock.clock(on)
  drawRow(on)
  const ui = await $.ui.mount(ROW({ cost: { usd: 0.004 } }))
  expect(await ui.find({ type: 'Text', text: /\$0\./ })).toBeUndefined()
  await ui.unmount()
})

test('a denied tool call is not counted for the agent', async ($, on) => {
  mock.clock(on)
  drawRow(on)
  on('tool.call', () => ({ deny: 'no' }) as never)
  await $.tool.call({ tool: 'Bash', input: { command: 'ls' }, agentId: 'a1' } as never)
  const ui = await $.ui.mount(ROW())
  expect(await ui.find({ type: 'Text', text: /tools?/ })).toBeUndefined()
  await ui.unmount()
})

test('/subagents lists the agents of the session with their state and cost', async ($, on) => {
  mock.clock(on)
  on('agent.list', () => ({ value: [agent({ cost: { usd: 0.5 } }), agent({ id: 'a2', type: 'Explore', status: 'completed', name: 'finder', tokenSamples: [5] })] as never }))
  const ui = await $.ui.mount({ plugin: 'hud', surface: 'terminal', component: 'Pane', requestId: 'subagents', props: {} })
  expect(await ui.find({ type: 'Text', text: /^… $/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /Reading the code · Haiku 4\.5 · .*2\.5k tok · \$0\.50/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^✓ $/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^finder $/ })).toBeDefined()
  expect(await ui.find({ type: 'Raster' })).toBeDefined()
  expect(await ui.find({ type: 'Button', text: /Close/ })).toBeDefined()
  await ui.unmount()
})

test('/subagents says so when there are none', async ($, on) => {
  mock.clock(on)
  on('agent.list', () => ({ value: [] }))
  const ui = await $.ui.mount({ plugin: 'hud', surface: 'terminal', component: 'Pane', requestId: 'subagents', props: {} })
  expect(await ui.find({ type: 'Text', text: /No subagents yet\./ })).toBeDefined()
  await ui.unmount()
})

test('a merged PR says merged instead of its checks', async ($, on) => {
  mock.clock(on)
  on('session.usage', () => usage(10))
  on('settings.read', () => ({ value: {} }))
  on('session.start', () => ({ cwd: '/r' }))
  on('command.register', () => ({ value: undefined }))
  on('process.run', (_$, e) => ({
    value: { exitCode: 0, stderr: '', isStdoutTruncated: false, isStderrTruncated: false, stdout: e.argv[1] === 'remote' ? 'git@github.com:o/r.git\n' : e.argv[0] === 'gh' ? JSON.stringify({ number: 62, url: 'https://x/62', state: 'MERGED', statusCheckRollup: [{ status: 'IN_PROGRESS' }] }) : '' },
  }))
  bottom(on)
  await $.session.start({ cwd: '/r' })
  const ui = await $.ui.mount({ plugin: 'hud', surface: 'terminal', ...BAND })
  expect(await ui.find({ type: 'Text', text: /merged/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /\uf252/ })).toBeUndefined()
  await ui.unmount()
})

test('/ctx draws the breakdown grid and one row per category', async ($, on) => {
  const square = (categoryName: string, isFilled: boolean) => ({ color: 'x', isFilled, categoryName, tokens: 1, percentage: 1, squareFullness: 1 })
  on('session.usage', () => ({
    value: {
      startedAt: 0,
      rateLimits: [],
      context: {
        tokens: 30000,
        window: 200000,
        percent: 15,
        breakdown: {
          categories: [
            { name: 'System prompt', tokens: 20000, color: 'x', isDeferred: false, kind: 'used' },
            { name: 'Messages', tokens: 10000, color: 'x', isDeferred: false, kind: 'used' },
            { name: 'Free space', tokens: 170000, color: 'x', isDeferred: false, kind: 'free' },
          ],
          totalTokens: 30000,
          maxTokens: 200000,
          percentage: 15,
          gridRows: [[square('System prompt', true), square('Messages', true), square('Free space', false)]],
          model: 'opus',
        },
      },
    },
  }))
  const ui = await $.ui.mount({ plugin: 'hud', surface: 'terminal', component: 'Pane', requestId: 'ctx', props: { bodyColumns: 80 } as never })
  expect(await ui.find({ type: 'Text', text: /opus · 30\.0k of 200\.0k \(15%\)/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /System prompt/ })).toBeDefined()
  expect(await ui.find({ type: 'Raster' })).toBeDefined()
  await ui.unmount()
})

// A reply's work-item references become links to the origin's forge, with the kind's glyph unless NO_COLOR is set.
const REPLY = { component: 'AssistantMessage', props: { text: 'Fixed in #12, see `#13`.', isFirstOfReply: true } } as const
const remote = (on) => {
  on('settings.read', () => ({ value: {} }))
  on('session.start', () => ({ cwd: '/r' }))
  on('command.register', () => ({ value: undefined }))
  // A fork: origin is mine, upstream the parent the references link to.
  const out = { 'git remote': 'origin\nupstream\n', 'git remote get-url origin': 'git@github.com:me/r.git\n', 'git remote get-url upstream': 'git@github.com:o/r.git\n' }
  on('process.run', (_$, e) => {
    const stdout = out[e.argv.join(' ')]
    return { value: { exitCode: stdout ? 0 : 1, stderr: '', isStdoutTruncated: false, isStderrTruncated: false, stdout: stdout ?? '' } }
  })
  on('ui.render', { component: 'AssistantMessage' }, ($, e) => $.ui.resolve(e).Markdown({ text: e.props.text }))
}

// Under NO_COLOR the rewrite is plain markdown handed to the engine; in colour the reply is a tree of our own, its
// line with the reference a Text row holding a Link.
test("a reply's #N links to the issue as plain markdown under NO_COLOR", async ($, on) => {
  mock.clock(on)
  mock.env(on, { NO_COLOR: '1' })
  remote(on)
  await $.session.start({ cwd: '/r' })
  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ plugin: 'hud', surface, ...REPLY })
    expect(await ui.find({ type: 'Markdown', text: 'Fixed in [#12](https://github.com/o/r/issues/12), see `#13`.' })).toBeDefined()
    await ui.unmount()
  }
})

test("a reply's #N is a coloured link with its kind's colour, and a secret is masked", async ($, on) => {
  mock.clock(on)
  mock.env(on, {})
  remote(on)
  await $.session.start({ cwd: '/r' })
  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ plugin: 'hud', surface, component: 'AssistantMessage', props: { text: 'Fixed in #12, key ghp_abcdefghijklmnopqrstuvwx1234.', isFirstOfReply: true } })
    const link = await ui.find({ type: 'Link' })
    expect(link?.props.href).toBe('https://github.com/o/r/issues/12')
    expect(await ui.find({ type: 'Text', text: '#12' })).toBeDefined() // no state known: no glyph, it may be a PR
    expect(await ui.find({ type: 'Text', text: '••••••••' })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /ghp_abcdef/ })).toBeUndefined()
    await ui.unmount()
  }
})

// A table holding a rewrite is drawn as a table of our own, its cells in colour and linked, every border a Text row
// or a fixed-width Box so the columns stay straight; a table already drawn in characters is left as written.
test('a markdown table in a coloured reply keeps its colour and links; a drawn table is left as written', { options: { markdown: false } }, async ($, on) => {
  mock.clock(on)
  mock.env(on, {})
  remote(on)
  await $.session.start({ cwd: '/r' })
  const md = 'Fixed in #12.\n\n| issue | check |\n|---|---|\n| #13 | passed |\n| #14 | failed |'
  for (const surface of ['terminal', 'desktop'] as const) {
    let ui = await $.ui.mount({ plugin: 'hud', surface, component: 'AssistantMessage', props: { text: md, isFirstOfReply: true } })
    expect(await ui.find({ type: 'Markdown', text: /\| issue \|/ })).toBeUndefined()
    expect(await ui.find({ type: 'Text', text: /^┌─+┬─+┐$/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: '#13' })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: '✓ passed' })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: '✗ failed' })).toBeDefined()
    await ui.unmount()
    const drawn = '+-----+--------+\n| #12 | passed |\n+-----+--------+'
    ui = await $.ui.mount({ plugin: 'hud', surface, component: 'AssistantMessage', props: { text: drawn, isFirstOfReply: true } })
    expect(await ui.find({ type: 'Markdown', text: drawn })).toBeDefined()
    await ui.unmount()
  }
})

test('the system prompt says a reference of another repository is written whole', async ($, on) => {
  mock.clock(on)
  mock.env(on, {})
  remote(on)
  on('prompt.compose', () => ({ sections: [{ id: 'intro', text: 'You are Claude.', scope: 'shared' }] }))
  await $.session.start({ cwd: '/r' })
  const { sections } = await $.prompt.compose({ model: 'claude-opus-5-5', promptModel: 'claude-opus-5-5', surfaces: [], tools: [], outputStyle: null, traits: [] })
  expect(sections.map((s) => s.id)).toEqual(['intro', 'hud:refs'])
  expect(sections[1]?.text).toMatch(/bare `#N` means an issue or pull request of o\/r, .*`owner\/repo#N`/)
})

test('/refresh-refs forgets the lookups: a reference whose state failed is looked up again', async ($, on) => {
  mock.clock(on)
  mock.env(on, {})
  on('settings.read', () => ({ value: {} }))
  on('session.start', () => ({ cwd: '/r' }))
  on('command.register', () => ({ value: undefined }))
  let gh = 0
  on('process.run', (_$, e) => {
    const argv = e.argv.join(' ')
    const out = argv === 'git remote' ? 'origin\n' : argv === 'git remote get-url origin' ? 'git@github.com:o/r.git\n' : argv.startsWith('gh api') && ++gh > 1 ? JSON.stringify({ state: 'open', pull_request: { merged_at: null } }) : null
    return { value: { exitCode: out ? 0 : 1, stderr: '', isStdoutTruncated: false, isStderrTruncated: false, stdout: out ?? '' } }
  })
  on('ui.render', { component: 'AssistantMessage' }, ($, e) => $.ui.resolve(e).Markdown({ text: e.props.text }))
  await $.session.start({ cwd: '/r' })
  const reply = { plugin: 'hud', surface: 'terminal', component: 'AssistantMessage', props: { text: 'See #12.', isFirstOfReply: true } } as const
  let ui = await $.ui.mount(reply)
  await ui.unmount()
  expect(gh).toBe(1) // the lookup failed: no state yet
  const { text } = await $.command.run({ command: 'refresh-refs', args: '' })
  expect(text).toMatch(/looked up again/)
  ui = await $.ui.mount(reply)
  await ui.unmount()
  expect(gh).toBe(2) // asked again at once, not after the 30-second retry
})

const OFF = Object.fromEntries(['replyRefs', 'replyState', 'replySecrets', 'replyUrls', 'replyPaths', 'replyFileLinks', 'replyCommits', 'replyTimes', 'replyStatus'].map((k) => [k, 'off']))
test('with every reply feature off the reply is left to the engine', { options: { ...OFF, markdown: false } }, async ($, on) => {
  mock.clock(on)
  mock.env(on, {})
  remote(on)
  await $.session.start({ cwd: '/r' })
  const ui = await $.ui.mount({ plugin: 'hud', surface: 'terminal', ...REPLY })
  expect(await ui.find({ type: 'Markdown', text: 'Fixed in #12, see `#13`.' })).toBeDefined()
  await ui.unmount()
})
