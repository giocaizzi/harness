import { expect, mock, test } from 'claude-code/testing'

const usage = (percent: number) => ({
  value: {
    startedAt: 0,
    context: { tokens: 0, window: 1000000, percent: 12 },
    rateLimits: [{ kind: 'five_hour', percentUsed: percent, resetsAt: '2030-01-01T00:00:00Z' }],
  },
})

// GUARD_THROTTLE as `mode`, every other variable unset.
const throttle = (on: Parameters<Parameters<typeof test>[1]>[1], mode?: string, extra: Record<string, string> = {}) =>
  on('env.get', (_$, e) => ({ value: e.name === 'GUARD_THROTTLE' ? mode : extra[e.name] }))

test('at the throttle level a spawn runs with a toast by default (warn)', async ($, on) => {
  on('session.usage', () => usage(95))
  on('agent.spawn', () => ({ model: 'haiku', agentId: 'a1' }))
  throttle(on, undefined)
  const toasts: string[] = []
  on('ui.toast', (_$, e) => (toasts.push(e.text), { value: undefined }))
  const r = await $.agent.spawn({ prompt: 'x' })
  expect(r.deny).toBeUndefined()
  expect(toasts.length).toBe(1)
  expect(toasts[0]).toContain('95%')
})

test('an unknown GUARD_THROTTLE value falls back to warn', async ($, on) => {
  on('session.usage', () => usage(95))
  on('agent.spawn', () => ({ model: 'haiku', agentId: 'a1' }))
  throttle(on, 'bogus')
  expect((await $.agent.spawn({ prompt: 'x' })).deny).toBeUndefined()
})

test('GUARD_THROTTLE=deny refuses subagents at the throttle level', async ($, on) => {
  on('session.usage', () => usage(95))
  on('agent.spawn', () => ({ model: 'haiku', agentId: 'a1' }))
  throttle(on, 'deny')
  const r = await $.agent.spawn({ prompt: 'x' })
  expect(r.deny).toContain('95%')
})

test('GUARD_THROTTLE=off lets spawns run without a toast', async ($, on) => {
  on('session.usage', () => usage(95))
  on('agent.spawn', () => ({ model: 'haiku', agentId: 'a1' }))
  throttle(on, 'off')
  on('ui.toast', () => {
    throw new Error('must not toast')
  })
  expect((await $.agent.spawn({ prompt: 'x' })).deny).toBeUndefined()
})

test('GUARD_THROTTLE=ask starts the subagent the person allows', async ($, on) => {
  mock.clock(on)
  on('session.usage', () => usage(95))
  on('agent.spawn', () => ({ model: 'haiku', agentId: 'a1' }))
  throttle(on, 'ask')
  answer(on, 'Allow')
  expect((await $.agent.spawn({ prompt: 'x', description: 'review' })).deny).toBeUndefined()
})

test('GUARD_THROTTLE=ask refuses the subagent the person denies', async ($, on) => {
  mock.clock(on)
  on('session.usage', () => usage(95))
  on('agent.spawn', () => ({ model: 'haiku', agentId: 'a1' }))
  throttle(on, 'ask')
  answer(on, 'Deny')
  expect((await $.agent.spawn({ prompt: 'x', description: 'review' })).deny).toContain('The user declined')
})

test('GUARD_THROTTLE=ask parks the spawn nobody answers, never called a user deny', async ($, on) => {
  const clock = mock.clock(on)
  on('session.usage', () => usage(95))
  on('agent.spawn', () => ({ model: 'haiku', agentId: 'a1' }))
  throttle(on, 'ask')
  on('tool.call', { tool: 'AskUserQuestion' }, () => new Promise(() => {}))
  const pending = $.agent.spawn({ prompt: 'x', description: 'review' })
  await clock.advance(60_000)
  const r = await pending
  expect(r.deny).toContain('not a refusal')
  expect(r.deny).not.toContain('declined')
})

test('GUARD_THROTTLE=ask unattended parks the spawn without showing the dialog', async ($, on) => {
  on('session.usage', () => usage(95))
  on('agent.spawn', () => ({ model: 'haiku', agentId: 'a1' }))
  throttle(on, 'ask', { GUARD_UNATTENDED: '1' })
  on('tool.call', { tool: 'AskUserQuestion' }, () => {
    throw new Error('must not ask')
  })
  expect((await $.agent.spawn({ prompt: 'x', description: 'review' })).deny).toContain('not a refusal')
})

test('subagents are allowed below the throttle level', async ($, on) => {
  on('session.usage', () => usage(40))
  on('agent.spawn', () => ({ model: 'haiku', agentId: 'a1' }))
  throttle(on, 'deny')
  const r = await $.agent.spawn({ prompt: 'x' })
  expect(r.deny).toBeUndefined()
})

test('a throttle denial posts a record to the collector when the session exports to one', async ($, on) => {
  on('session.usage', () => usage(95))
  on('agent.spawn', () => ({ model: 'haiku', agentId: 'a1' }))
  on('env.get', (_$, e) => ({ value: ({ OTEL_EXPORTER_OTLP_ENDPOINT: 'http://collector', GUARD_THROTTLE: 'deny' } as Record<string, string>)[e.name] }))
  const posted: string[] = []
  let markFetchStarted = () => {}
  const fetchStarted = new Promise<void>((resolve) => { markFetchStarted = resolve })
  on('http.fetch', (_$, e) => {
    posted.push(e.url)
    markFetchStarted()
    return { value: { status: 200, ok: true, headers: {}, text: '' } }
  })
  const r = await $.agent.spawn({ prompt: 'x' })
  await fetchStarted
  expect(r.deny).toContain('95%')
  expect(posted).toEqual(['http://collector/v1/logs'])
})

test('throttle telemetry has a short timeout and cannot hold the spawn decision', async ($, on) => {
  on('session.usage', () => usage(95))
  on('agent.spawn', () => ({ model: 'haiku', agentId: 'a1' }))
  on('env.get', (_$, e) => ({ value: ({ OTEL_EXPORTER_OTLP_ENDPOINT: 'http://collector', GUARD_THROTTLE: 'deny' } as Record<string, string>)[e.name] }))
  let markFetchStarted = () => {}
  const fetchStarted = new Promise<void>((resolve) => { markFetchStarted = resolve })
  let fetchInit: unknown
  let releaseFetch: (() => void) | undefined
  on('http.fetch', (_$, e) => {
    fetchInit = e.init
    markFetchStarted()
    return new Promise((resolve) => {
      releaseFetch = () => resolve({ value: { status: 200, ok: true, headers: {}, text: '' } })
    })
  })
  let decisionSettled = false
  const decision = $.agent.spawn({ prompt: 'x' }).then((result) => {
    decisionSettled = true
    return result
  })
  try {
    await fetchStarted
    await Promise.resolve()
    expect(decisionSettled).toBe(true)
    expect(fetchInit).toHaveProperty('timeoutMs', 2000)
  } finally {
    releaseFetch?.()
  }
  expect((await decision).deny).toContain('95%')
})

test('without an endpoint a throttle denial posts nothing and does no repo or session enrichment', async ($, on) => {
  on('session.usage', () => usage(95))
  on('agent.spawn', () => ({ model: 'haiku', agentId: 'a1' }))
  throttle(on, 'deny')
  let sessionLookups = 0
  let gitLookups = 0
  on('session.cwd', () => (sessionLookups++, { value: '/repo' }))
  on('process.run', () => (gitLookups++, { value: { exitCode: 0, stdout: '', stderr: '' } }))
  on('http.fetch', () => {
    throw new Error('must not post')
  })
  expect((await $.agent.spawn({ prompt: 'x' })).deny).toContain('95%')
  expect([sessionLookups, gitLookups]).toEqual([0, 0])
})

// The test's tool.check hook stands for the engine: an ask from the guard's command hook. Scoped to Bash: since
// Claude Code 2.1.307 the kit checks the dialog's own AskUserQuestion call too, and an ask there refuses it.
const ask = () => ({ decision: 'ask' as const, reason: 'guard: recursive delete', hook: 'PreToolUse' })
const call = { tool: 'Bash', input: { command: 'rm -r build' }, tool_use_id: 't1' } as never

// The person picks `label` in the plugin's dialog.
function answer(on: Parameters<Parameters<typeof test>[1]>[1], label: string) {
  on('tool.call', { tool: 'AskUserQuestion' }, (_$, e) => ({ result: { questions: e.questions, answers: { [e.questions[0].question]: label } } }) as never)
}

test('an ask the person allows in the guard dialog runs', async ($, on) => {
  mock.clock(on)
  on('tool.check', { tool: 'Bash' }, ask)
  answer(on, 'Allow')
  expect((await $.tool.check(call)).decision).toBe('allow')
})

test('an ask the person denies is refused, and the agent is told not to retry', async ($, on) => {
  mock.clock(on)
  on('tool.check', { tool: 'Bash' }, ask)
  answer(on, 'Deny')
  const r = await $.tool.check(call)
  expect(r.decision).toBe('deny')
  expect(r.reason).toContain('The user denied')
  expect(r.reason).toContain('Do not retry')
})

test('an ask nobody answers is parked after the timeout, never called a user deny', async ($, on) => {
  const clock = mock.clock(on)
  on('tool.check', { tool: 'Bash' }, ask)
  on('tool.call', { tool: 'AskUserQuestion' }, () => new Promise(() => {}))
  const pending = $.tool.check(call)
  await clock.advance(60_000)
  const r = await pending
  expect(r.decision).toBe('deny')
  expect(r.reason).toContain('No answer')
  expect(r.reason).toContain('not a refusal')
  expect(r.reason).not.toContain('denied')
  // The call, not the tool: "Bash was not run" read as "Bash is unavailable".
  expect(r.reason).toContain('this call (rm -r build) was not run; other calls still run')
  expect(r.reason).not.toContain('Bash')
})

test('an ask whose dialog cannot show (headless, dismissed) is parked, not called a user deny', async ($, on) => {
  on('tool.check', { tool: 'Bash' }, ask)
  on('tool.call', { tool: 'AskUserQuestion' }, () => {
    throw new Error('no dialog')
  })
  const r = await $.tool.check(call)
  expect(r.decision).toBe('deny')
  expect(r.reason).toContain('could not be shown')
  expect(r.reason).not.toContain('denied')
})

test('dontAsk mode leaves the ask to the engine', async ($, on) => {
  on('tool.check', { tool: 'Bash' }, ask)
  on('tool.call', { tool: 'AskUserQuestion' }, () => {
    throw new Error('must not ask')
  })
  on('classic.UserPromptSubmit', () => ({}))
  await $.classic.UserPromptSubmit({ prompt: 'x', permission_mode: 'dontAsk' } as never)
  expect((await $.tool.check(call)).decision).toBe('ask')
})

test("with the mode unknown (a reload, a first call), Claude Code's own ask stays with it, even unattended", async ($, on) => {
  on('env.get', (_$, e) => ({ value: e.name === 'GUARD_UNATTENDED' ? '1' : undefined }))
  on('tool.check', () => ({ decision: 'ask' as const, reason: 'core' }))
  on('tool.call', { tool: 'AskUserQuestion' }, () => {
    throw new Error('must not ask')
  })
  expect((await $.tool.check(call)).decision).toBe('ask')
})

test("with the mode unknown, the guard's own ask is still parked unattended", async ($, on) => {
  on('env.get', (_$, e) => ({ value: e.name === 'GUARD_UNATTENDED' ? '1' : undefined }))
  on('tool.check', { tool: 'Bash' }, ask)
  const r = await $.tool.check(call)
  expect(r.decision).toBe('deny')
  expect(r.reason).toContain('unattended run')
})

// Records posted to the collector, by event name, with the attributes as a map and trace ids read from the record.
interface CollectedRecords {
  records: Record<string, string | undefined>[]
  waitFor(count: number): Promise<void>
}

function collector(on: Parameters<Parameters<typeof test>[1]>[1], env: Record<string, string>): CollectedRecords {
  on('env.get', (_$, e) => ({ value: env[e.name] }))
  const records: Record<string, string | undefined>[] = []
  const waiting = new Map<number, () => void>()
  const waitFor = (count: number) => {
    if (records.length >= count) return Promise.resolve()
    return new Promise<void>((resolve) => waiting.set(count, resolve))
  }
  on('http.fetch', (_$, e) => {
    const rec = JSON.parse(String(e.init?.body)).resourceLogs[0].scopeLogs[0].logRecords[0]
    records.push({
      ...Object.fromEntries(rec.attributes.map((a: { key: string; value: { stringValue: string } }) => [a.key, a.value.stringValue])),
      $traceId: rec.traceId,
      $spanId: rec.spanId,
      $hasTraceId: String(Object.hasOwn(rec, 'traceId')),
      $hasSpanId: String(Object.hasOwn(rec, 'spanId')),
    })
    waiting.get(records.length)?.()
    waiting.delete(records.length)
    return { value: { status: 200, ok: true, headers: {}, text: '' } }
  })
  return { records, waitFor }
}
const traceparent = '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01'
const settle = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve()
}

test('every ask outcome is reported as guard.ask_result', async ($, on) => {
  const clock = mock.clock(on)
  const posted = collector(on, { OTEL_EXPORTER_OTLP_ENDPOINT: 'http://collector' })
  on('tool.check', { tool: 'Bash' }, ask)
  answer(on, 'Allow')
  await $.tool.check(call)
  await clock.advance(1)
  await posted.waitFor(1)
  expect(posted.records.map((p) => [p['event.name'], p.result, p.tool, p.harness, p.harness_legacy])).toEqual([
    ['guard.ask_result', 'allow', 'Bash', 'claude-code', 'claude'],
  ])
  expect(posted.records[0]?.wait_ms).toBeDefined()
})

test('an ask_result carries canonical and migration harness attrs, trace context, version, repo and command class, never the command', async ($, on) => {
  const clock = mock.clock(on)
  const posted = collector(on, { OTEL_EXPORTER_OTLP_ENDPOINT: 'http://collector', GUARD_TRACEPARENT: traceparent })
  on('fs.read', (_$, e) => ({ value: e.path.endsWith('plugin.json') ? '{"version":"9.9.9"}' : '' }))
  on('process.run', () => ({ value: { exitCode: 0, stdout: 'https://token@example.com/acme/widgets.git\n', stderr: '' } }))
  on('tool.check', { tool: 'Bash' }, ask)
  answer(on, 'Allow')
  await $.tool.check(call)
  await clock.advance(1)
  await posted.waitFor(1)
  expect(posted.records.map((p) => [p.harness, p.harness_legacy, p.guard_version, p.repo, p.cmd_class, p.$traceId, p.$spanId])).toEqual([
    ['claude-code', 'claude', '9.9.9', 'acme/widgets', 'files', '4bf92f3577b34da6a3ce929d0e0e4736', '00f067aa0ba902b7'],
  ])
  expect(JSON.stringify(posted.records)).not.toContain('rm -r')
  expect(JSON.stringify(posted.records)).not.toContain('token')
})

test('malformed or absent GUARD_TRACEPARENT omits top-level trace ids and TRACEPARENT is ignored', async ($, on) => {
  const clock = mock.clock(on)
  const env: Record<string, string> = {
    OTEL_EXPORTER_OTLP_ENDPOINT: 'http://collector',
    GUARD_TRACEPARENT: 'malformed',
    TRACEPARENT: traceparent,
  }
  const posted = collector(on, env)
  on('tool.check', { tool: 'Bash' }, ask)
  answer(on, 'Allow')
  await $.tool.check(call)
  delete env.GUARD_TRACEPARENT
  await $.tool.check(call)
  await clock.advance(1)
  await posted.waitFor(2)
  expect(posted.records.map((p) => [p.$hasTraceId, p.$hasSpanId, p.$traceId, p.$spanId])).toEqual([
    ['false', 'false', undefined, undefined],
    ['false', 'false', undefined, undefined],
  ])
})

test('a throttle record carries trace context, the guard version, the repo from the first remote without origin, and cmd_class spawn', async ($, on) => {
  on('session.usage', () => usage(95))
  on('agent.spawn', () => ({ model: 'haiku', agentId: 'a1' }))
  const posted = collector(on, { OTEL_EXPORTER_OTLP_ENDPOINT: 'http://collector', GUARD_TRACEPARENT: traceparent })
  on('ui.toast', () => ({ value: undefined }))
  on('fs.read', () => ({ value: '{"version":"9.9.9"}' }))
  on('process.run', (_$, e) => {
    const a = e.argv.join(' ')
    if (a === 'git remote get-url origin') return { value: { exitCode: 2, stdout: '', stderr: '' } }
    if (a === 'git remote') return { value: { exitCode: 0, stdout: 'upstream\n', stderr: '' } }
    return { value: { exitCode: 0, stdout: 'git@example.com:acme/tools.git\n', stderr: '' } }
  })
  await $.agent.spawn({ prompt: 'x' })
  await posted.waitFor(1)
  expect(posted.records.map((p) => [p['event.name'], p.guard_version, p.repo, p.cmd_class, p.$traceId, p.$spanId])).toEqual([
    ['guard.throttle', '9.9.9', 'acme/tools', 'spawn', '4bf92f3577b34da6a3ce929d0e0e4736', '00f067aa0ba902b7'],
  ])
})

test('a lookup that throws leaves the record without repo, and later records still go out', async ($, on) => {
  const clock = mock.clock(on)
  const posted = collector(on, { OTEL_EXPORTER_OTLP_ENDPOINT: 'http://collector' })
  on('process.run', () => {
    throw new Error('no git')
  })
  on('tool.check', { tool: 'Bash' }, ask)
  answer(on, 'Allow')
  await $.tool.check(call)
  await $.tool.check(call)
  await clock.advance(1)
  await posted.waitFor(2)
  expect(posted.records.map((p) => [p['event.name'], p.repo])).toEqual([['guard.ask_result', undefined], ['guard.ask_result', undefined]])
})

test('a timeout is reported as guard.ask_result timeout', async ($, on) => {
  const clock = mock.clock(on)
  const posted = collector(on, { OTEL_EXPORTER_OTLP_ENDPOINT: 'http://collector' })
  on('tool.check', { tool: 'Bash' }, ask)
  on('tool.call', { tool: 'AskUserQuestion' }, () => new Promise(() => {}))
  const pending = $.tool.check(call)
  await clock.advance(60_000)
  await pending
  await posted.waitFor(1)
  expect(posted.records.map((p) => p.result)).toEqual(['timeout'])
})

test('the mod falls back to the GUARD_-prefixed endpoint, and GUARD_OTEL=off sends nothing or enriches it', async ($, on) => {
  on('session.usage', () => usage(95))
  on('agent.spawn', () => ({ model: 'haiku', agentId: 'a1' }))
  const env: Record<string, string> = { GUARD_OTEL_EXPORTER_OTLP_ENDPOINT: 'http://guard-collector' }
  const posted = collector(on, env)
  let sessionLookups = 0
  let gitLookups = 0
  on('session.cwd', () => (sessionLookups++, { value: '/otel-off-repo' }))
  on('process.run', () => (gitLookups++, { value: { exitCode: 0, stdout: '', stderr: '' } }))
  on('ui.toast', () => ({ value: undefined }))
  await $.agent.spawn({ prompt: 'x' })
  await posted.waitFor(1)
  expect(posted.records.map((p) => p['event.name'])).toEqual(['guard.throttle'])
  env.GUARD_OTEL = 'off'
  sessionLookups = 0
  gitLookups = 0
  await $.agent.spawn({ prompt: 'x' })
  await settle()
  expect(posted.records.length).toBe(1)
  expect([sessionLookups, gitLookups]).toEqual([0, 0])
})

test('GUARD_ASK_TIMEOUT_MS sets the timeout', async ($, on) => {
  const clock = mock.clock(on)
  on('env.get', (_$, e) => ({ value: e.name === 'GUARD_ASK_TIMEOUT_MS' ? '5000' : undefined }))
  on('tool.check', { tool: 'Bash' }, ask)
  on('tool.call', { tool: 'AskUserQuestion' }, () => new Promise(() => {}))
  const pending = $.tool.check(call)
  await clock.advance(5000)
  const r = await pending
  expect(r.decision).toBe('deny')
  expect(r.reason).toContain('5 seconds')
})

test('GUARD_UNATTENDED parks an ask at once, without showing the dialog', async ($, on) => {
  const clock = mock.clock(on)
  const posted = collector(on, { GUARD_UNATTENDED: '1', OTEL_EXPORTER_OTLP_ENDPOINT: 'http://collector' })
  on('tool.check', { tool: 'Bash' }, ask)
  on('tool.call', { tool: 'AskUserQuestion' }, () => {
    throw new Error('must not ask')
  })
  const r = await $.tool.check(call)
  expect(r.decision).toBe('deny')
  expect(r.reason).toContain('unattended run')
  expect(r.reason).toContain('not a refusal')
  await clock.advance(1)
  await posted.waitFor(1)
  expect(posted.records.map((p) => [p.result, p.via])).toEqual([['unavailable', 'unattended']])
})

test('GUARD_ASK_TIMEOUT_MS=0 leaves the ask to the engine', async ($, on) => {
  on('env.get', (_$, e) => ({ value: e.name === 'GUARD_ASK_TIMEOUT_MS' ? '0' : undefined }))
  on('tool.check', { tool: 'Bash' }, ask)
  on('tool.call', { tool: 'AskUserQuestion' }, () => {
    throw new Error('must not ask')
  })
  expect((await $.tool.check(call)).decision).toBe('ask')
})

test('an invalid GUARD_ASK_TIMEOUT_MS keeps the default', async ($, on) => {
  const clock = mock.clock(on)
  on('env.get', (_$, e) => ({ value: e.name === 'GUARD_ASK_TIMEOUT_MS' ? '1m' : undefined }))
  on('tool.check', { tool: 'Bash' }, ask)
  on('tool.call', { tool: 'AskUserQuestion' }, () => new Promise(() => {}))
  const pending = $.tool.check(call)
  await clock.advance(60_000)
  expect((await pending).reason).toContain('60 seconds')
})

test('a query, a non-ask and a question are left to the engine', async ($, on) => {
  on('tool.check', (_$, e) => (e.tool === 'Read' ? { decision: 'allow' as const } : ask()))
  on('tool.call', { tool: 'AskUserQuestion' }, () => {
    throw new Error('must not ask')
  })
  expect((await $.tool.check({ tool: 'Bash', input: { command: 'rm -r build' } })).decision).toBe('ask')
  expect((await $.tool.check({ tool: 'Read', input: { file_path: 'a' }, tool_use_id: 't2' } as never)).decision).toBe('allow')
  expect((await $.tool.check({ tool: 'ExitPlanMode', input: {}, tool_use_id: 't3' } as never)).decision).toBe('ask')
})

test("auto mode's own asks stay with its classifier", async ($, on) => {
  on('tool.check', () => ({ decision: 'ask' as const, reason: 'core' }))
  on('tool.call', { tool: 'AskUserQuestion' }, () => {
    throw new Error('must not ask')
  })
  on('classic.UserPromptSubmit', () => ({}))
  await $.classic.UserPromptSubmit({ prompt: 'x', permission_mode: 'auto' } as never)
  expect((await $.tool.check(call)).decision).toBe('ask')
})

test('a throttle record says what happened to the spawn and which mode decided it', async ($, on) => {
  on('session.usage', () => usage(95))
  on('agent.spawn', () => ({ model: 'haiku', agentId: 'a1' }))
  const env: Record<string, string> = { OTEL_EXPORTER_OTLP_ENDPOINT: 'http://collector' }
  const posted = collector(on, env)
  on('ui.toast', () => ({ value: undefined }))
  await $.agent.spawn({ prompt: 'x' })
  await posted.waitFor(1)
  env.GUARD_THROTTLE = 'deny'
  await $.agent.spawn({ prompt: 'x' })
  await posted.waitFor(2)
  expect(posted.records.map((p) => [p.action, p.mode])).toEqual([['warn', 'warn'], ['deny', 'deny']])
})
