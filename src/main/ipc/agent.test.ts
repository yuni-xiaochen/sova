import { EventEmitter } from 'node:events'
import type { WebContents } from 'electron'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentStreamEvent, AgentTurnRequest } from '../../shared/agent.ts'
import { createAgent, type AgentHostPort } from './agent.ts'

function sender() {
  return Object.assign(new EventEmitter(), {
    mainFrame: {},
    isDestroyed: vi.fn(() => false),
    send: vi.fn(),
  })
}

function deferred() {
  let resolve!: () => void
  let reject!: (error: unknown) => void
  const promise = new Promise<void>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

interface TurnChannel {
  request: AgentTurnRequest
  signal?: AbortSignal
  push(event: AgentStreamEvent): void
  end(): void
  aborted(): boolean
}

function createHost(options: { honorAbort?: boolean } = {}) {
  const channels = new Map<string, TurnChannel>()
  const clearDocumentSessions = vi.fn()
  const clearSession = vi.fn()
  const host: AgentHostPort = {
    async *streamTurn(request, signal) {
      const key = `${request.sessionId}\u0000${request.turnId}`
      const items: AgentStreamEvent[] = []
      const waiters: Array<(result: IteratorResult<AgentStreamEvent>) => void> = []
      let closed = false
      const wake = () => {
        while (waiters.length > 0) waiters.shift()!({ value: undefined as never, done: true })
      }
      const channel: TurnChannel = {
        request,
        signal,
        push(event) {
          if (closed) return
          const waiter = waiters.shift()
          if (waiter) waiter({ value: event, done: false })
          else items.push(event)
        },
        end() {
          closed = true
          wake()
        },
        aborted: () => signal?.aborted === true,
      }
      channels.set(key, channel)
      if (options.honorAbort !== false) {
        signal?.addEventListener('abort', () => channel.end(), { once: true })
      }
      try {
        while (true) {
          if (items.length > 0) {
            yield items.shift()!
            continue
          }
          if (closed) return
          const result = await new Promise<IteratorResult<AgentStreamEvent>>((resolve) => {
            waiters.push(resolve)
          })
          if (result.done) return
          yield result.value
        }
      } finally {
        closed = true
        wake()
      }
    },
    clearDocumentSessions,
    clearSession,
  }
  return {
    host,
    channels,
    clearDocumentSessions,
    clearSession,
    channel(sessionId: string, turnId: string) {
      return channels.get(`${sessionId}\u0000${turnId}`)
    },
  }
}

function started(turnId: string, role: 'tutor' = 'tutor'): AgentStreamEvent {
  return { type: 'turn.started', turnId, role, startedAt: new Date().toISOString() }
}

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

afterEach(() => {
  vi.useRealTimers()
  vi.clearAllMocks()
})

describe('agent turn lifecycle over AgentHost', () => {
  it('can be cancelled while requirePage is pending and never emits turn.started', async () => {
    const gate = deferred()
    const { host } = createHost()
    const agent = createAgent(() => gate.promise, host)
    const view = sender()
    const ids = { sessionId: 'doc-1', turnId: 'turn-1' }
    const request = {
      ...ids,
      role: 'tutor' as const,
      prompt: '解释',
      selection: { documentId: 'doc-1', page: 2, exactQuote: '原句' },
    }
    const starting = agent['agent.startTurn'](request, view as unknown as WebContents)
    expect(await agent['agent.cancelTurn'](ids, view as unknown as WebContents)).toEqual({
      turnId: ids.turnId,
      cancelled: true,
    })
    gate.resolve()
    await expect(starting).resolves.toEqual({ sessionId: ids.sessionId, turnId: ids.turnId })
    expect(view.send).toHaveBeenCalledExactlyOnceWith(
      'agent.streamEvent',
      expect.objectContaining({
        sessionId: ids.sessionId,
        event: expect.objectContaining({ type: 'turn.error', turnId: ids.turnId, code: 'CANCELLED' }),
      }),
    )
    expect(view.send.mock.calls.some(([, payload]) => payload.event.type === 'turn.started')).toBe(
      false,
    )
    expect(await agent['agent.cancelTurn'](ids, view as unknown as WebContents)).toEqual({
      turnId: ids.turnId,
      cancelled: false,
    })
    expect(view.send).toHaveBeenCalledTimes(1)
  })

  it('cleans a validating turn when requirePage rejects', async () => {
    const gate = deferred()
    const { host } = createHost()
    const agent = createAgent(() => gate.promise, host)
    const view = sender()
    const request = {
      sessionId: 'doc-2',
      turnId: 'turn-2',
      role: 'tutor' as const,
      prompt: '解释',
      selection: { documentId: 'doc-2', page: 1, exactQuote: '原句' },
    }
    const starting = agent['agent.startTurn'](request, view as unknown as WebContents)
    gate.reject(new Error('page missing'))
    await expect(starting).rejects.toThrow('page missing')
    expect(view.listenerCount('destroyed')).toBe(0)
    expect(await agent['agent.cancelTurn'](request, view as unknown as WebContents)).toEqual({
      turnId: request.turnId,
      cancelled: false,
    })
    expect(view.send).not.toHaveBeenCalled()
  })

  it('cancels validating and streaming turns when their document is deleted and clears host sessions', async () => {
    const validating = deferred()
    const { host, clearDocumentSessions, channel } = createHost()
    const agent = createAgent(
      (selection) => (selection.documentId === 'doc-a' ? validating.promise : undefined),
      host,
    )
    const view = sender()
    const requestA = {
      sessionId: 'session-a',
      turnId: 'turn-a',
      role: 'tutor' as const,
      prompt: '解释',
      selection: { documentId: 'doc-a', page: 1, exactQuote: '原句' },
    }
    const starting = agent['agent.startTurn'](requestA, view as unknown as WebContents)
    agent.cancelDocumentTurns(['doc-a'])
    validating.resolve()
    await starting
    expect(view.send).toHaveBeenCalledTimes(1)
    expect(view.send.mock.calls[0]![1].event).toMatchObject({ type: 'turn.error', code: 'CANCELLED' })
    expect(clearDocumentSessions).toHaveBeenCalledWith(['doc-a'])

    const requestB = {
      sessionId: 'session-b',
      turnId: 'turn-b',
      role: 'tutor' as const,
      prompt: '解释',
      selection: { documentId: 'doc-b', page: 1, exactQuote: '原句' },
    }
    const startingB = agent['agent.startTurn'](requestB, view as unknown as WebContents)
    await Promise.resolve()
    channel('session-b', 'turn-b')!.push(started('turn-b'))
    await startingB
    expect(view.send.mock.calls.at(-1)![1].event.type).toBe('turn.started')
    agent.cancelDocumentTurns(['doc-b'])
    channel('session-b', 'turn-b')!.push({
      type: 'delta.text',
      turnId: 'turn-b',
      text: '迟到内容',
    })
    await flush()
    const bEvents = view.send.mock.calls.filter(([, payload]) => payload.sessionId === 'session-b')
    expect(bEvents.map(([, payload]) => payload.event.type)).toEqual(['turn.started', 'turn.error'])
    expect(bEvents[1]![1].event).toMatchObject({ type: 'turn.error', code: 'CANCELLED' })
    expect(clearDocumentSessions).toHaveBeenLastCalledWith(['doc-b'])
  })

  it('cancels a streaming turn once, aborts the host signal and drops late chunks', async () => {
    const { host, channel } = createHost({ honorAbort: false })
    const agent = createAgent(() => {}, host)
    const view = sender()
    const ids = { sessionId: 'session', turnId: 'turn' }
    const starting = agent['agent.startTurn'](
      { ...ids, role: 'tutor', documentId: 'doc-stream', currentPage: 4, prompt: '解释' },
      view as unknown as WebContents,
    )
    const turnChannel = channel('session', 'turn')!
    expect(turnChannel.request).toMatchObject({
      sessionId: 'session',
      turnId: 'turn',
      documentId: 'doc-stream',
      currentPage: 4,
    })
    turnChannel.push(started('turn'))
    await starting
    turnChannel.push({ type: 'delta.text', turnId: 'turn', text: '第一段' })
    await flush()
    expect(view.send.mock.calls.at(-1)![1].event).toMatchObject({ type: 'delta.text', text: '第一段' })
    expect(await agent['agent.cancelTurn'](ids, view as unknown as WebContents)).toEqual({
      turnId: ids.turnId,
      cancelled: true,
    })
    expect(turnChannel.aborted()).toBe(true)
    expect(view.send.mock.calls.map(([, payload]) => payload.event.type)).toEqual([
      'turn.started',
      'delta.text',
      'turn.error',
    ])
    turnChannel.push({ type: 'delta.text', turnId: 'turn', text: '不应出现' })
    turnChannel.push({ type: 'turn.completed', turnId: 'turn', completedAt: new Date().toISOString() })
    turnChannel.end()
    await flush()
    expect(view.send).toHaveBeenCalledTimes(3)
    expect(view.send.mock.calls.some(([, payload]) => payload.event.text === '不应出现')).toBe(false)
    expect(await agent['agent.cancelTurn'](ids, view as unknown as WebContents)).toEqual({
      turnId: ids.turnId,
      cancelled: false,
    })
  })

  it('cancels document turns matched by request.documentId even when sessionId differs', async () => {
    const { host, clearDocumentSessions, channel } = createHost()
    const agent = createAgent(() => {}, host)
    const view = sender()
    const ids = { sessionId: 'session-x#2', turnId: 'turn-x' }
    const starting = agent['agent.startTurn'](
      { ...ids, role: 'tutor', prompt: '解释', documentId: 'doc-x' },
      view as unknown as WebContents,
    )
    channel(ids.sessionId, ids.turnId)!.push(started(ids.turnId))
    await starting
    agent.cancelDocumentTurns(['doc-x'])
    expect(view.send).toHaveBeenCalledTimes(2)
    expect(view.send.mock.calls[1]![1].event).toMatchObject({ type: 'turn.error', code: 'CANCELLED' })
    expect(clearDocumentSessions).toHaveBeenCalledWith(['doc-x'])
  })

  it('resolves cancelled turns when requirePage later rejects', async () => {
    const gate = deferred()
    const { host } = createHost()
    const agent = createAgent(() => gate.promise, host)
    const view = sender()
    const request = {
      sessionId: 'doc-cancel',
      turnId: 'turn-cancel',
      role: 'tutor' as const,
      prompt: '解释',
      selection: { documentId: 'doc-cancel', page: 1, exactQuote: '原句' },
    }
    const starting = agent['agent.startTurn'](request, view as unknown as WebContents)
    expect(await agent['agent.cancelTurn'](request, view as unknown as WebContents)).toEqual({
      turnId: request.turnId,
      cancelled: true,
    })
    gate.reject(new Error('document not found'))
    await expect(starting).resolves.toEqual({
      sessionId: request.sessionId,
      turnId: request.turnId,
    })
    expect(view.send).toHaveBeenCalledExactlyOnceWith(
      'agent.streamEvent',
      expect.objectContaining({
        event: expect.objectContaining({ type: 'turn.error', code: 'CANCELLED' }),
      }),
    )
  })

  it('cleans up without sending when the sender is destroyed mid-validation or mid-stream', async () => {
    const gate = deferred()
    const { host, clearDocumentSessions, channel } = createHost()
    const agent = createAgent(() => gate.promise, host)
    const view = sender()
    const request = {
      sessionId: 'doc-3',
      turnId: 'turn-3',
      role: 'tutor' as const,
      prompt: '解释',
      selection: { documentId: 'doc-3', page: 1, exactQuote: '原句' },
    }
    const starting = agent['agent.startTurn'](request, view as unknown as WebContents)
    view.isDestroyed.mockReturnValue(true)
    view.emit('destroyed')
    expect(view.listenerCount('destroyed')).toBe(0)
    gate.resolve()
    await starting
    expect(view.send).not.toHaveBeenCalled()
    expect(clearDocumentSessions).toHaveBeenCalledWith(['doc-3'])

    const second = createHost()
    const streaming = createAgent(() => {}, second.host)
    const view2 = sender()
    const ids = { sessionId: 'session', turnId: 'turn' }
    const starting2 = streaming['agent.startTurn'](
      { ...ids, role: 'tutor', prompt: '解释', documentId: 'doc-stream' },
      view2 as unknown as WebContents,
    )
    const turnChannel = second.channel(ids.sessionId, ids.turnId)!
    turnChannel.push(started(ids.turnId))
    await starting2
    view2.isDestroyed.mockReturnValue(true)
    view2.emit('destroyed')
    expect(turnChannel.aborted()).toBe(true)
    expect(view2.listenerCount('destroyed')).toBe(0)
    expect(second.clearDocumentSessions).toHaveBeenCalledWith(['doc-stream'])
    expect(view2.send).toHaveBeenCalledTimes(1)
  })

  it('rejects duplicate active (sessionId, turnId) with CONFLICT and releases after completion', async () => {
    const { host, channel } = createHost()
    const agent = createAgent(() => {}, host)
    const view = sender()
    const ids = { sessionId: 'dup', turnId: 'same' }
    const request = { ...ids, role: 'tutor' as const, prompt: '解释' }
    const starting = agent['agent.startTurn'](request, view as unknown as WebContents)
    channel(ids.sessionId, ids.turnId)!.push(started(ids.turnId))
    await starting
    await expect(agent['agent.startTurn'](request, view as unknown as WebContents)).rejects.toMatchObject({
      error: { code: 'CONFLICT' },
    })
    const turnChannel = channel(ids.sessionId, ids.turnId)!
    turnChannel.push({ type: 'turn.completed', turnId: ids.turnId, completedAt: new Date().toISOString() })
    turnChannel.end()
    await flush()
    expect(view.send.mock.calls.at(-1)![1].event.type).toBe('turn.completed')
    const again = agent['agent.startTurn'](request, view as unknown as WebContents)
    channel(ids.sessionId, ids.turnId)!.push(started(ids.turnId))
    await expect(again).resolves.toEqual(ids)
  })

  it('emits a single fallback error when the host stream ends without a terminal event or throws', async () => {
    const view = sender()
    const emptyHost: AgentHostPort = {
      async *streamTurn(request) {
        yield started(request.turnId)
      },
    }
    const agent = createAgent(() => {}, emptyHost)
    await agent['agent.startTurn'](
      { sessionId: 's1', turnId: 't1', role: 'tutor', prompt: '解释' },
      view as unknown as WebContents,
    )
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(view.send.mock.calls.map(([, payload]) => payload.event.type)).toEqual([
      'turn.started',
      'turn.error',
    ])
    expect(view.send.mock.calls[1]![1].event).toMatchObject({
      type: 'turn.error',
      code: 'PROVIDER_ERROR',
    })

    const view2 = sender()
    const throwingHost: AgentHostPort = {
      async *streamTurn(request) {
        yield started(request.turnId)
        throw new Error('boom')
      },
    }
    const agent2 = createAgent(() => {}, throwingHost)
    await agent2['agent.startTurn'](
      { sessionId: 's2', turnId: 't2', role: 'tutor', prompt: '解释' },
      view2 as unknown as WebContents,
    )
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(view2.send.mock.calls.map(([, payload]) => payload.event.type)).toEqual([
      'turn.started',
      'turn.error',
    ])
  })

  it('clears only the requested sessionId on cancelTurn with clearSession and keeps normal cancel history', async () => {
    const { host, clearSession, channel } = createHost()
    const agent = createAgent(() => {}, host)
    const view = sender()
    expect(
      await agent['agent.cancelTurn'](
        { sessionId: 'old-session', turnId: 'missing', clearSession: true },
        view as unknown as WebContents,
      ),
    ).toEqual({ turnId: 'missing', cancelled: false })
    expect(clearSession).toHaveBeenCalledWith('old-session')
    expect(clearSession).toHaveBeenCalledTimes(1)

    const ids = { sessionId: 'active-session', turnId: 'active-turn' }
    const starting = agent['agent.startTurn'](
      { ...ids, role: 'tutor', prompt: '解释' },
      view as unknown as WebContents,
    )
    channel(ids.sessionId, ids.turnId)!.push(started(ids.turnId))
    await starting
    expect(
      await agent['agent.cancelTurn'](
        { ...ids, clearSession: true },
        view as unknown as WebContents,
      ),
    ).toEqual({ turnId: ids.turnId, cancelled: true })
    expect(clearSession).toHaveBeenLastCalledWith('active-session')
    expect(
      view.send.mock.calls.filter(([, payload]) => payload.event.type === 'turn.error'),
    ).toHaveLength(1)

    clearSession.mockClear()
    const normalIds = { sessionId: 'normal-session', turnId: 'normal-turn' }
    const startingNormal = agent['agent.startTurn'](
      { ...normalIds, role: 'tutor', prompt: '解释' },
      view as unknown as WebContents,
    )
    channel(normalIds.sessionId, normalIds.turnId)!.push(started(normalIds.turnId))
    await startingNormal
    expect(
      await agent['agent.cancelTurn'](normalIds, view as unknown as WebContents),
    ).toEqual({ turnId: normalIds.turnId, cancelled: true })
    expect(clearSession).not.toHaveBeenCalled()
  })

  it('rejects conflicting documentId and selection.documentId before touching the host', async () => {
    const { host } = createHost()
    const agent = createAgent(() => {}, host)
    const view = sender()
    await expect(
      agent['agent.startTurn'](
        {
          sessionId: 'conflict',
          turnId: 'turn',
          role: 'tutor',
          prompt: '解释',
          documentId: 'doc-b',
          selection: { documentId: 'doc-a', page: 1, exactQuote: '原句' },
        },
        view as unknown as WebContents,
      ),
    ).rejects.toMatchObject({ error: { code: 'INVALID_INPUT' } })
    expect(view.send).not.toHaveBeenCalled()
    expect(view.listenerCount('destroyed')).toBe(0)
  })

  it('dispose closes the turn entry and aborts validating and streaming turns', async () => {
    const gate = deferred()
    const { host, channel } = createHost()
    const agent = createAgent(
      (selection) => (selection.documentId === 'doc-a' ? gate.promise : undefined),
      host,
    )
    const view = sender()
    const validating = agent['agent.startTurn'](
      {
        sessionId: 'doc-a',
        turnId: 'validating',
        role: 'tutor',
        prompt: '解释',
        selection: { documentId: 'doc-a', page: 1, exactQuote: '原句' },
      },
      view as unknown as WebContents,
    )
    const streamIds = { sessionId: 'stream-session', turnId: 'stream-turn' }
    const startingStream = agent['agent.startTurn'](
      { ...streamIds, role: 'tutor', prompt: '解释', documentId: 'doc-stream' },
      view as unknown as WebContents,
    )
    const streamChannel = channel(streamIds.sessionId, streamIds.turnId)!
    streamChannel.push(started(streamIds.turnId))
    await startingStream
    expect(streamChannel.aborted()).toBe(false)

    agent.dispose()
    expect(streamChannel.aborted()).toBe(true)
    expect(agent.dispose).toBeTypeOf('function')
    gate.resolve()
    await expect(validating).resolves.toEqual({ sessionId: 'doc-a', turnId: 'validating' })
    expect(view.listenerCount('destroyed')).toBe(0)
    expect(view.send.mock.calls.some(([, payload]) => payload.event.type === 'turn.started' && payload.sessionId === 'doc-a')).toBe(false)

    await expect(
      agent['agent.startTurn'](
        { sessionId: 'after-dispose', turnId: 'n', role: 'tutor', prompt: '解释' },
        view as unknown as WebContents,
      ),
    ).rejects.toMatchObject({ error: { code: 'CANCELLED' } })
    streamChannel.push({ type: 'delta.text', turnId: streamIds.turnId, text: 'disposed' })
    await flush()
    expect(view.send.mock.calls.some(([, payload]) => payload.event.text === 'disposed')).toBe(false)
    expect(
      agent['agent.cancelTurn'](streamIds, view as unknown as WebContents),
    ).toEqual({ turnId: streamIds.turnId, cancelled: false })
  })

  it('binds each sessionId to its first document and clears the binding on document deletion', async () => {
    const { host, channel, clearDocumentSessions } = createHost()
    const agent = createAgent(() => {}, host)
    const view = sender()
    const first = { sessionId: 'cross-session', turnId: 't1', documentId: 'doc-a' }
    const starting = agent['agent.startTurn'](
      { ...first, role: 'tutor', prompt: '问A' },
      view as unknown as WebContents,
    )
    channel(first.sessionId, first.turnId)!.push(started(first.turnId))
    await starting
    channel(first.sessionId, first.turnId)!.push({
      type: 'turn.completed',
      turnId: first.turnId,
      completedAt: new Date().toISOString(),
    })
    await flush()

    await expect(
      agent['agent.startTurn'](
        { sessionId: 'cross-session', turnId: 't2', role: 'tutor', prompt: '问B', documentId: 'doc-b' },
        view as unknown as WebContents,
      ),
    ).rejects.toMatchObject({ error: { code: 'CONFLICT' } })

    agent.cancelDocumentTurns(['doc-a'])
    expect(clearDocumentSessions).toHaveBeenCalledWith(['doc-a'])
    const rebound = { sessionId: 'cross-session', turnId: 't3', documentId: 'doc-b' }
    const startingRebound = agent['agent.startTurn'](
      { ...rebound, role: 'tutor', prompt: '问B' },
      view as unknown as WebContents,
    )
    channel(rebound.sessionId, rebound.turnId)!.push(started(rebound.turnId))
    await expect(startingRebound).resolves.toEqual({
      sessionId: rebound.sessionId,
      turnId: rebound.turnId,
    })

    // Clearing a session via cancelTurn(clearSession) releases its binding.
    agent.cancelDocumentTurns(['doc-b'])
    const clearSession = vi.fn()
    const host2 = { ...host, clearSession }
    const agent2 = createAgent(() => {}, host2)
    const view2 = sender()
    const first2 = { sessionId: 'clear-bind', turnId: 'c1', documentId: 'doc-a' }
    const starting2 = agent2['agent.startTurn'](
      { ...first2, role: 'tutor', prompt: '问A' },
      view2 as unknown as WebContents,
    )
    channel(first2.sessionId, first2.turnId)!.push(started(first2.turnId))
    await starting2
    await agent2['agent.cancelTurn'](
      { sessionId: 'clear-bind', turnId: 'missing-turn', clearSession: true },
      view2 as unknown as WebContents,
    )
    expect(clearSession).toHaveBeenCalledWith('clear-bind')
    const starting3 = agent2['agent.startTurn'](
      { sessionId: 'clear-bind', turnId: 'c2', role: 'tutor', prompt: '问B', documentId: 'doc-b' },
      view2 as unknown as WebContents,
    )
    channel('clear-bind', 'c2')!.push(started('c2'))
    await expect(starting3).resolves.toEqual({ sessionId: 'clear-bind', turnId: 'c2' })
  })

  it('isolates events whose turnId does not match the active turn', async () => {
    const { host, channel } = createHost()
    const agent = createAgent(() => {}, host)
    const view = sender()
    const ids = { sessionId: 'iso', turnId: 'turn-iso' }
    const starting = agent['agent.startTurn'](
      { ...ids, role: 'tutor', prompt: '解释' },
      view as unknown as WebContents,
    )
    const turnChannel = channel(ids.sessionId, ids.turnId)!
    turnChannel.push({ ...started('other-turn'), turnId: 'other-turn' })
    turnChannel.push(started(ids.turnId))
    await starting
    turnChannel.push({ type: 'delta.text', turnId: 'other-turn', text: '忽略' })
    turnChannel.push({ type: 'delta.text', turnId: ids.turnId, text: '保留' })
    await flush()
    expect(view.send.mock.calls.some(([, payload]) => payload.event.text === '忽略')).toBe(false)
    expect(view.send.mock.calls.at(-1)![1].event).toMatchObject({ type: 'delta.text', text: '保留' })
  })

  it('registers session document bindings only after completed history and ignores failed preflight turns', async () => {
    const { host, channel, clearDocumentSessions } = createHost()
    const agent = createAgent(() => {}, host)
    const view = sender()
    const first = { sessionId: 'session-keep', turnId: 'keep-1', documentId: 'doc-a' }
    const startingFirst = agent['agent.startTurn'](
      { ...first, role: 'tutor', prompt: '问文档A' },
      view as unknown as WebContents,
    )
    channel(first.sessionId, first.turnId)!.push(started(first.turnId))
    await startingFirst
    channel(first.sessionId, first.turnId)!.push({
      type: 'turn.completed',
      turnId: first.turnId,
      completedAt: new Date().toISOString(),
    })
    await flush()

    for (let index = 0; index < 128; index++) {
      const ids = { sessionId: `failed-${index}`, turnId: `failed-turn-${index}` }
      const starting = agent['agent.startTurn'](
        {
          ...ids,
          role: 'tutor',
          prompt: '缺少密钥',
          documentId: `doc-failed-${index}`,
        },
        view as unknown as WebContents,
      )
      const turnChannel = channel(ids.sessionId, ids.turnId)!
      turnChannel.push(started(ids.turnId))
      await starting
      turnChannel.push({
        type: 'turn.error',
        turnId: ids.turnId,
        code: 'PROVIDER_ERROR',
        message: '尚未配置 API Key',
      })
      await flush()
    }

    await expect(
      agent['agent.startTurn'](
        { sessionId: 'session-keep', turnId: 'keep-conflict', role: 'tutor', prompt: '问文档B', documentId: 'doc-b' },
        view as unknown as WebContents,
      ),
    ).rejects.toMatchObject({ error: { code: 'CONFLICT' } })

    // Failed sessions never produced history, so they are not bound to their document.
    const failedRebind = { sessionId: 'failed-127', turnId: 'failed-rebind', documentId: 'doc-b' }
    const startingRebind = agent['agent.startTurn'](
      { ...failedRebind, role: 'tutor', prompt: '换文档' },
      view as unknown as WebContents,
    )
    channel(failedRebind.sessionId, failedRebind.turnId)!.push(started(failedRebind.turnId))
    await expect(startingRebind).resolves.toEqual({
      sessionId: failedRebind.sessionId,
      turnId: failedRebind.turnId,
    })
    await agent['agent.cancelTurn'](
      { sessionId: failedRebind.sessionId, turnId: failedRebind.turnId },
      view as unknown as WebContents,
    )

    agent.cancelDocumentTurns(['doc-a'])
    expect(clearDocumentSessions).toHaveBeenCalledWith(['doc-a'])
    const rebound = { sessionId: 'session-keep', turnId: 'keep-2', documentId: 'doc-b' }
    const startingAfterClear = agent['agent.startTurn'](
      { ...rebound, role: 'tutor', prompt: '删除文档A后问B' },
      view as unknown as WebContents,
    )
    channel(rebound.sessionId, rebound.turnId)!.push(started(rebound.turnId))
    await expect(startingAfterClear).resolves.toEqual({
      sessionId: rebound.sessionId,
      turnId: rebound.turnId,
    })
  })

  it('rejects a concurrent turn for the same session with a different authorized document', async () => {
    const { host, channel } = createHost()
    const agent = createAgent(() => {}, host)
    const view = sender()
    const first = { sessionId: 'session-active', turnId: 'active-1', documentId: 'doc-a' }
    const starting = agent['agent.startTurn'](
      { ...first, role: 'tutor', prompt: '问文档A' },
      view as unknown as WebContents,
    )
    channel(first.sessionId, first.turnId)!.push(started(first.turnId))
    await starting
    await expect(
      agent['agent.startTurn'](
        { sessionId: 'session-active', turnId: 'active-2', role: 'tutor', prompt: '问文档B', documentId: 'doc-b' },
        view as unknown as WebContents,
      ),
    ).rejects.toMatchObject({ error: { code: 'CONFLICT' } })
    await agent['agent.cancelTurn'](
      { sessionId: first.sessionId, turnId: first.turnId },
      view as unknown as WebContents,
    )
  })
})
