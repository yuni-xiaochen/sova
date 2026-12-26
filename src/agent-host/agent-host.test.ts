import { describe, expect, it, vi } from 'vitest'
import { FakeAgentProvider } from '../../tools/fake-agent/provider.ts'
import type {
  AgentProvider,
  AgentStreamEvent,
  AgentTurnRequest,
  ModelProviderPresetId,
} from '../shared/index.ts'
import type { AppSettings } from '../shared/ipc.ts'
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

function settingsFor(
  activeProvider: ModelProviderPresetId,
  overrides: Partial<AppSettings['providers']['deepseek']> = {},
): AppSettings {
  const preset = (id: ModelProviderPresetId, label: string) => ({
    id,
    label,
    baseUrl: '',
    model: '',
    hasApiKey: false,
  })
  return {
    theme: 'system',
    activeProvider,
    providers: {
      'openai-compatible': { ...preset('openai-compatible', 'OpenAI 兼容'), ...overrides },
      deepseek: { ...preset('deepseek', 'DeepSeek'), ...overrides },
      'fake-agent': preset('fake-agent', '本地演示'),
    },
    updatedAt: '2026-01-01T00:00:00.000Z',
  }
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

describe('AgentHost routing', () => {
  it('routes fake-agent turns to FakeAgent without touching the Pi provider', async () => {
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
    const getProviderApiKey = vi.fn(async () => 'sk-never')
    const host = new AgentHost({
      storage: emptyStorage,
      settings: { get: async () => settingsFor('fake-agent'), getProviderApiKey },
      fake: fake.provider,
      pi,
    })
    const events = await collect(host.streamTurn(request()))
    expect(events.map((event) => event.type)).toEqual(['turn.started', 'delta.text', 'turn.completed'])
    expect(fake.calls).toHaveLength(1)
    expect(piStream).not.toHaveBeenCalled()
    expect(getProviderApiKey).not.toHaveBeenCalled()
  })

  it('routes deepseek and openai-compatible turns to Pi with the active provider config', async () => {
    for (const providerId of ['deepseek', 'openai-compatible'] as const) {
      const pi = stubProvider([
        { type: 'turn.started', turnId: 'turn-1', role: 'tutor', startedAt: 't' },
        { type: 'turn.completed', turnId: 'turn-1', completedAt: 't' },
      ])
      const fake = stubProvider([])
      const settings = settingsFor(providerId, { baseUrl: 'https://example.test/v1', model: 'm1' })
      const host = new AgentHost({
        storage: emptyStorage,
        settings: { get: async () => settings, getProviderApiKey: async () => undefined },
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
      })
    }
  })

  it('emits a single terminal error when settings cannot be read', async () => {
    const host = new AgentHost({
      storage: emptyStorage,
      settings: {
        get: async () => {
          throw new Error('disk down')
        },
        getProviderApiKey: async () => undefined,
      },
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
      settings: { get: async () => settingsFor('fake-agent'), getProviderApiKey: async () => undefined },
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
      settings: { get: async () => settingsFor('fake-agent'), getProviderApiKey: async () => undefined },
      fake: noisy.provider,
    })
    const quiet = await collect(noisyHost.streamTurn(request()))
    expect(quiet.map((event) => event.type)).toEqual(['turn.started', 'turn.completed'])
  })

  it('delegates session cleanup and dispose to providers', () => {
    const fakeDispose = vi.fn()
    const fake = Object.assign(stubProvider([]).provider, { dispose: fakeDispose })
    const pi = {
      streamTurn: vi.fn(),
      clearDocumentSessions: vi.fn(),
      clearSession: vi.fn(),
      dispose: vi.fn(),
    } as unknown as PiAgentProvider
    const host = new AgentHost({
      storage: emptyStorage,
      settings: { get: async () => settingsFor('fake-agent'), getProviderApiKey: async () => undefined },
      fake,
      pi,
    })
    host.clearDocumentSessions(['doc-1', 'doc-2'])
    host.clearSession('session-x')
    expect(pi.clearDocumentSessions).toHaveBeenCalledWith(['doc-1', 'doc-2'])
    expect(pi.clearSession).toHaveBeenCalledWith('session-x')
    host.dispose()
    expect(pi.dispose).toHaveBeenCalledOnce()
    expect(fakeDispose).toHaveBeenCalledOnce()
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
        .filter((event): event is Extract<AgentStreamEvent, { type: 'delta.text' }> => event.type === 'delta.text')
        .map((event) => event.text)
        .join('')
      expect(text).toContain('$')
      expect(text).toContain('$$')
      expect(text).toContain('\\theta')
      expect(text).toContain(role === 'tutor' ? '伴读助教' : role === 'researcher' ? '科研助手' : '知识整理员')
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

  it('attaches a source whenever the turn carries documentId and cancels cleanly via AbortSignal', async () => {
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

    const slow = new FakeAgentProvider(60)
    const controller = new AbortController()
    const cancelled: AgentStreamEvent[] = []
    for await (const event of slow.streamTurn(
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
  })
})
