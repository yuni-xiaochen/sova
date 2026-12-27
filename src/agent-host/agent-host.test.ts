import { describe, expect, it, vi } from 'vitest'
import { FakeAgentProvider } from '../../tools/fake-agent/provider.ts'
import type {
  AgentProvider,
  AgentStreamEvent,
  AgentTurnRequest,
  ModelProviderPresetId,
} from '../shared/index.ts'
import type { AgentHostProviderAccess, AgentHostSettings } from './index.ts'
import { AgentHost } from './index.ts'
import type { PiAgentProvider } from './pi-provider.ts'
import type { AgentToolStorage } from './tools.ts'

const emptyStorage: AgentToolStorage = {
  async getDocumentFile() {
    return null
  },
  async listDocuments() {
    return []
  },
  async searchCards() {
    return []
  },
}

function accessFor(
  activeProvider: ModelProviderPresetId,
  overrides: Partial<AgentHostProviderAccess['config']> = {},
  apiKey?: string,
): AgentHostProviderAccess {
  const label =
    activeProvider === 'fake-agent'
      ? '本地演示'
      : activeProvider === 'deepseek'
        ? 'DeepSeek'
        : 'OpenAI 兼容'
  return {
    activeProvider,
    config: { id: activeProvider, label, baseUrl: '', model: '', hasApiKey: false, ...overrides },
    ...(apiKey !== undefined ? { apiKey } : {}),
  }
}

function settingsPort(access: AgentHostProviderAccess | (() => Promise<AgentHostProviderAccess>)) {
  const getActiveProviderAccess = vi.fn(
    typeof access === 'function' ? access : async () => access,
  )
  return { settings: { getActiveProviderAccess } satisfies AgentHostSettings, getActiveProviderAccess }
}

function request(overrides: Partial<AgentTurnRequest> = {}): AgentTurnRequest {
  return {
    sessionId: 'session-1',
    turnId: 'turn-1',
    role: 'tutor',
    prompt: '请解释',
    ...overrides,
  }
}

async function collect(stream: AsyncIterable<AgentStreamEvent>) {
  const events: AgentStreamEvent[] = []
  for await (const event of stream) events.push(event)
  return events
}

function stubProvider(events: AgentStreamEvent[] | (() => AsyncIterable<AgentStreamEvent>)) {
  const calls: Array<{ request: AgentTurnRequest; signal?: AbortSignal; options?: unknown }> = []
  const streamTurn = (
    req: AgentTurnRequest,
    signal?: AbortSignal,
    ...rest: unknown[]
  ): AsyncIterable<AgentStreamEvent> => {
    calls.push({ request: req, signal, options: rest[0] })
    if (typeof events === 'function') return events()
    return (async function* () {
      for (const event of events) yield event
    })()
  }
  const provider: AgentProvider = { id: 'stub', streamTurn }
  return { provider, calls }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

describe('AgentHost routing', () => {
  it('aborts an online turn before instantiating a deferred provider', async () => {
    const host = new AgentHost({
      storage: emptyStorage,
      settings: settingsPort(accessFor('deepseek')).settings,
    })
    const controller = new AbortController()
    controller.abort()
    const events = await collect(host.streamTurn(request(), controller.signal))
    expect(events[1]).toMatchObject({ type: 'turn.error', code: 'CANCELLED' })
    host.dispose()
  })

  it('routes fake-agent turns to FakeAgent with one atomic access read and no API key use', async () => {
    const fake = stubProvider([
      { type: 'turn.started', turnId: 'turn-1', role: 'tutor', startedAt: 't' },
      { type: 'delta.text', turnId: 'turn-1', text: 'fake' },
      { type: 'turn.completed', turnId: 'turn-1', completedAt: 't' },
    ])
    const piStream = vi.fn()
    const pi = {
      streamTurn: piStream,
      clearDocumentSessions: vi.fn(),
      clearSession: vi.fn(),
      dispose: vi.fn(),
    } as unknown as PiAgentProvider
    const port = settingsPort(accessFor('fake-agent'))
    const host = new AgentHost({
      storage: emptyStorage,
      settings: port.settings,
      fake: fake.provider,
      pi,
    })
    const events = await collect(host.streamTurn(request()))
    expect(events.map((event) => event.type)).toEqual(['turn.started', 'delta.text', 'turn.completed'])
    expect(fake.calls).toHaveLength(1)
    expect(piStream).not.toHaveBeenCalled()
    expect(port.getActiveProviderAccess).toHaveBeenCalledTimes(1)
  })

  it('routes deepseek and openai-compatible turns to Pi with atomic config and key', async () => {
    for (const providerId of ['deepseek', 'openai-compatible'] as const) {
      const pi = stubProvider([
        { type: 'turn.started', turnId: 'turn-1', role: 'tutor', startedAt: 't' },
        { type: 'turn.completed', turnId: 'turn-1', completedAt: 't' },
      ])
      const fake = stubProvider([])
      const port = settingsPort(
        accessFor(
          providerId,
          {
            baseUrl: 'https://example.test/v1',
            model: 'm1',
            hasApiKey: true,
          },
          'sk-atomic-key',
        ),
      )
      const host = new AgentHost({
        storage: emptyStorage,
        settings: port.settings,
        fake: fake.provider,
        pi: pi.provider as unknown as PiAgentProvider,
      })
      const controller = new AbortController()
      const events = await collect(host.streamTurn(request(), controller.signal))
      expect(events.map((event) => event.type)).toEqual(['turn.started', 'turn.completed'])
      expect(fake.calls).toHaveLength(0)
      expect(pi.calls).toHaveLength(1)
      expect(pi.calls[0]!.request).toMatchObject({ sessionId: 'session-1', role: 'tutor' })
      expect(pi.calls[0]!.signal).toBeDefined()
      expect(pi.calls[0]!.options).toEqual({
        providerId,
        config: expect.objectContaining({ baseUrl: 'https://example.test/v1', model: 'm1' }),
        apiKey: 'sk-atomic-key',
      })
      expect(port.getActiveProviderAccess).toHaveBeenCalledTimes(1)
    }
  })

  it('emits a single terminal error when settings cannot be read', async () => {
    const port = settingsPort(async () => {
      throw new Error('disk down')
    })
    const host = new AgentHost({
      storage: emptyStorage,
      settings: port.settings,
      fake: stubProvider([]).provider,
    })
    const events = await collect(host.streamTurn(request()))
    expect(events).toEqual([
      { type: 'turn.started', turnId: 'turn-1', role: 'tutor', startedAt: expect.any(String) },
      {
        type: 'turn.error',
        turnId: 'turn-1',
        code: 'PROVIDER_ERROR',
        message: '读取模型设置失败，请检查本地存储。',
      },
    ])
  })

  it('wraps provider failures and late events into a single terminal result', async () => {
    const throwing = stubProvider(async function* () {
      yield { type: 'turn.started', turnId: 'turn-1', role: 'tutor', startedAt: 't' }
      yield { type: 'delta.text', turnId: 'turn-1', text: '部分输出' }
      throw new Error('boom at C:\\Users\\Alice\\file.txt')
    })
    const host = new AgentHost({
      storage: emptyStorage,
      settings: settingsPort(accessFor('fake-agent')).settings,
      fake: throwing.provider,
    })
    const failed = await collect(host.streamTurn(request()))
    expect(failed.map((event) => event.type)).toEqual(['turn.started', 'delta.text', 'turn.error'])
    const error = failed[2] as Extract<AgentStreamEvent, { type: 'turn.error' }>
    expect(error.code).toBe('PROVIDER_ERROR')
    expect(error.message).not.toContain('C:\\Users\\Alice')

    const noisy = stubProvider([
      { type: 'turn.started', turnId: 'turn-1', role: 'tutor', startedAt: 't' },
      { type: 'turn.completed', turnId: 'turn-1', completedAt: 't' },
      { type: 'delta.text', turnId: 'turn-1', text: 'late' },
      { type: 'turn.error', turnId: 'turn-1', code: 'PROVIDER_ERROR', message: 'late' },
    ])
    const noisyHost = new AgentHost({
      storage: emptyStorage,
      settings: settingsPort(accessFor('fake-agent')).settings,
      fake: noisy.provider,
    })
    const quiet = await collect(noisyHost.streamTurn(request()))
    expect(quiet.map((event) => event.type)).toEqual(['turn.started', 'turn.completed'])
  })

  it('closes its entry on dispose, aborts active turns and is idempotent', async () => {
    const pi = stubProvider(async function* (): AsyncIterable<AgentStreamEvent> {
      yield { type: 'turn.started', turnId: 'turn-1', role: 'tutor', startedAt: 't' }
      return
    })
    const dispose = vi.fn()
    const fake = Object.assign(stubProvider([]).provider, { dispose })
    const piDouble = {
      ...pi.provider,
      clearDocumentSessions: vi.fn(),
      clearSession: vi.fn(),
      dispose: vi.fn(),
    }
    const host = new AgentHost({
      storage: emptyStorage,
      settings: settingsPort(accessFor('fake-agent')).settings,
      fake,
      pi: piDouble as unknown as PiAgentProvider,
    })
    host.clearDocumentSessions(['doc-1', 'doc-2'])
    host.clearSession('session-x')
    expect(piDouble.clearDocumentSessions).toHaveBeenCalledWith(['doc-1', 'doc-2'])
    expect(piDouble.clearSession).toHaveBeenCalledWith('session-x')
    host.dispose()
    host.dispose()
    expect(dispose).toHaveBeenCalledOnce()
    expect(piDouble.dispose).toHaveBeenCalledOnce()

    const afterDispose = await collect(host.streamTurn(request()))
    expect(afterDispose.map((event) => event.type)).toEqual(['turn.started', 'turn.error'])
    expect(afterDispose[1]).toMatchObject({ code: 'CANCELLED' })
  })

  it('aborts an in-flight turn and rejects when disposed while an atomic access read is pending', async () => {
    const gate = deferred<AgentHostProviderAccess>()
    const port = settingsPort(() => gate.promise)
    const fake = stubProvider([
      { type: 'turn.started', turnId: 'turn-1', role: 'tutor', startedAt: 't' },
      { type: 'turn.completed', turnId: 'turn-1', completedAt: 't' },
    ])
    const host = new AgentHost({
      storage: emptyStorage,
      settings: port.settings,
      fake: fake.provider,
    })
    const starting = collect(host.streamTurn(request()))
    await Promise.resolve()
    host.dispose()
    gate.resolve(accessFor('fake-agent'))
    const events = await starting
    expect(events.map((event) => event.type)).toEqual(['turn.started', 'turn.error'])
    expect(events[1]).toMatchObject({ code: 'CANCELLED' })
    expect(fake.calls).toHaveLength(0)
  })

  it('aborts an active FakeAgent turn on dispose without leaking timers', async () => {
    const fake = new FakeAgentProvider(10_000)
    const pi = {
      streamTurn: vi.fn(),
      clearDocumentSessions: vi.fn(),
      clearSession: vi.fn(),
      dispose: vi.fn(),
    } as unknown as PiAgentProvider
    const host = new AgentHost({
      storage: emptyStorage,
      settings: settingsPort(accessFor('fake-agent')).settings,
      fake,
      pi,
    })
    const iterator = host.streamTurn(request())[Symbol.asyncIterator]()
    const first = await iterator.next()
    expect(first.value).toMatchObject({ type: 'turn.started' })
    const second = await iterator.next()
    expect(second.value).toMatchObject({ type: 'delta.thinking' })
    const pending = iterator.next()
    host.dispose()
    const terminal = await pending
    expect(terminal.value).toMatchObject({ type: 'turn.error', code: 'CANCELLED' })
    const done = await iterator.next()
    expect(done.done).toBe(true)
  })
})

describe('FakeAgentProvider scripted stream', () => {
  it('streams role-specific Markdown with inline and block LaTeX, one citation and one sourced card', async () => {
    const provider = new FakeAgentProvider(0)
    for (const role of ['tutor', 'researcher', 'curator'] as const) {
      const anchor = {
        documentId: 'doc-1',
        page: 3,
        exactQuote: 'learning rate decay stabilizes convergence',
        prefix: '前文 ',
        suffix: ' 后文',
      }
      const events = await collect(
        provider.streamTurn({
          sessionId: 'doc-1',
          turnId: `turn-${role}`,
          role,
          prompt: '解释这一句',
          action: 'explain',
          selection: anchor,
        }),
      )
      const types = events.map((event) => event.type)
      expect(types[0]).toBe('turn.started')
      expect(types.at(-1)).toBe('turn.completed')
      expect(types.filter((type) => type === 'turn.completed')).toHaveLength(1)
      const text = events
        .filter(
          (event): event is Extract<AgentStreamEvent, { type: 'delta.text' }> =>
            event.type === 'delta.text',
        )
        .map((event) => event.text)
        .join('')
      expect(text).toContain('$')
      expect(text).toContain('$$')
      expect(text).toContain('\\theta')
      expect(text).toContain(
        role === 'tutor' ? '伴读助教' : role === 'researcher' ? '科研助手' : '知识整理员',
      )
      const citations = events.filter((event) => event.type === 'citation.added')
      expect(citations).toHaveLength(1)
      expect(citations[0]).toMatchObject({
        citation: { anchor: { documentId: 'doc-1', page: 3, exactQuote: anchor.exactQuote } },
      })
      const cards = events.filter((event) => event.type === 'card.suggested')
      expect(cards).toHaveLength(1)
      expect(cards[0]).toMatchObject({
        draft: {
          tags: [role, 'explain'],
          source: {
            documentId: 'doc-1',
            page: 3,
            exactQuote: anchor.exactQuote,
            quote: anchor.exactQuote,
            prefix: '前文 ',
            suffix: ' 后文',
          },
        },
      })
    }
  })

  it('attaches a source whenever the turn carries documentId and omits fictitious demo citations', async () => {
    const provider = new FakeAgentProvider(0)
    const events = await collect(
      provider.streamTurn({
        sessionId: 'doc-2',
        turnId: 'turn-2',
        role: 'curator',
        prompt: '整理一下',
        documentId: 'doc-2',
        currentPage: 4,
      }),
    )
    const card = events.find((event) => event.type === 'card.suggested')
    expect(card).toMatchObject({
      draft: { source: { documentId: 'doc-2', page: 4, documentTitle: '当前文档' } },
    })

    const unbound = await collect(
      provider.streamTurn({
        sessionId: 'global-session',
        turnId: 'turn-unbound',
        role: 'tutor',
        prompt: '没有文档时回答',
      }),
    )
    expect(unbound.some((event) => event.type === 'citation.added')).toBe(false)
    const unboundCards = unbound.filter((event) => event.type === 'card.suggested')
    expect(unboundCards).toHaveLength(1)
    expect(unboundCards[0]).toMatchObject({ draft: { title: expect.any(String) } })
    expect(
      (unboundCards[0] as Extract<AgentStreamEvent, { type: 'card.suggested' }>).draft.source,
    ).toBeUndefined()
    expect(unbound.at(-1)?.type).toBe('turn.completed')
  })

  it('cancels cleanly via AbortSignal or dispose', async () => {
    const provider = new FakeAgentProvider(60)
    const controller = new AbortController()
    const cancelled: AgentStreamEvent[] = []
    for await (const event of provider.streamTurn(
      { sessionId: 's', turnId: 'slow', role: 'tutor', prompt: '解释' },
      controller.signal,
    )) {
      cancelled.push(event)
      controller.abort()
    }
    expect(cancelled.map((event) => event.type)).toContain('turn.error')
    const terminal = cancelled.filter(
      (event) => event.type === 'turn.completed' || event.type === 'turn.error',
    )
    expect(terminal).toHaveLength(1)
    expect(terminal[0]).toMatchObject({ type: 'turn.error', code: 'CANCELLED' })

    const disposedProvider = new FakeAgentProvider(10_000)
    const iterator = disposedProvider
      .streamTurn({ sessionId: 's', turnId: 'dispose', role: 'tutor', prompt: '解释' })
      [Symbol.asyncIterator]()
    expect((await iterator.next()).value).toMatchObject({ type: 'turn.started' })
    expect((await iterator.next()).value).toMatchObject({ type: 'delta.thinking' })
    const pending = iterator.next()
    disposedProvider.dispose()
    expect((await pending).value).toMatchObject({ type: 'turn.error', code: 'CANCELLED' })
    expect((await iterator.next()).done).toBe(true)
    const afterDispose = await collect(
      disposedProvider.streamTurn({
        sessionId: 's',
        turnId: 'after',
        role: 'tutor',
        prompt: '解释',
      }),
    )
    expect(afterDispose.map((event) => event.type)).toEqual(['turn.started', 'turn.error'])
    expect(afterDispose[1]).toMatchObject({ code: 'CANCELLED' })
  })
})
