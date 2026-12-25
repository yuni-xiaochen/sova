import { EventEmitter } from 'node:events'
import type { WebContents } from 'electron'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createAgent } from './agent.ts'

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

afterEach(() => {
  vi.useRealTimers()
  vi.clearAllMocks()
})

describe('agent turn lifecycle during async page validation', () => {
  it('can be cancelled while requirePage is pending and never emits turn.started', async () => {
    vi.useFakeTimers()
    const gate = deferred()
    const agent = createAgent(() => gate.promise)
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
    vi.runAllTimers()
    expect(view.send).toHaveBeenCalledExactlyOnceWith(
      'agent.streamEvent',
      expect.objectContaining({
        sessionId: ids.sessionId,
        event: expect.objectContaining({ type: 'turn.error', turnId: ids.turnId, code: 'CANCELLED' }),
      }),
    )
    expect(
      view.send.mock.calls.some(([, payload]) => payload.event.type === 'turn.started'),
    ).toBe(false)
    expect(await agent['agent.cancelTurn'](ids, view as unknown as WebContents)).toEqual({
      turnId: ids.turnId,
      cancelled: false,
    })
    expect(view.send).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('cleans a validating turn when requirePage rejects', async () => {
    vi.useFakeTimers()
    const gate = deferred()
    const agent = createAgent(() => gate.promise)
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
    expect(vi.getTimerCount()).toBe(0)
  })

  it('cancels validating and streaming turns when their document is deleted', async () => {
    vi.useFakeTimers()
    const validating = deferred()
    const agent = createAgent((selection) => {
      if (selection.documentId === 'doc-a') return validating.promise
    })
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

    const requestB = {
      sessionId: 'session-b',
      turnId: 'turn-b',
      role: 'tutor' as const,
      prompt: '解释',
      selection: { documentId: 'doc-b', page: 1, exactQuote: '原句' },
    }
    await agent['agent.startTurn'](requestB, view as unknown as WebContents)
    expect(view.send.mock.calls.at(-1)![1].event.type).toBe('turn.started')
    agent.cancelDocumentTurns(['doc-b'])
    vi.runAllTimers()
    const bEvents = view.send.mock.calls.filter(([, payload]) => payload.sessionId === 'session-b')
    expect(bEvents.map(([, payload]) => payload.event.type)).toEqual([
      'turn.started',
      'turn.error',
    ])
    expect(bEvents[1]![1].event).toMatchObject({ type: 'turn.error', code: 'CANCELLED' })
    expect(vi.getTimerCount()).toBe(0)
  })

  it('cancels a streaming turn once and drops timers when the sender is destroyed mid-validation', async () => {
    vi.useFakeTimers()
    const gate = deferred()
    const agent = createAgent(() => gate.promise)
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

    const streaming = createAgent(() => {})
    const view2 = sender()
    const ids = { sessionId: 'session', turnId: 'turn' }
    await streaming['agent.startTurn'](
      { ...ids, role: 'tutor', prompt: '解释' },
      view2 as unknown as WebContents,
    )
    expect(
      await streaming['agent.cancelTurn'](ids, view2 as unknown as WebContents),
    ).toEqual({ turnId: ids.turnId, cancelled: true })
    expect(
      await streaming['agent.cancelTurn'](ids, view2 as unknown as WebContents),
    ).toEqual({ turnId: ids.turnId, cancelled: false })
    vi.runAllTimers()
    expect(view2.send.mock.calls.map(([, payload]) => payload.event.type)).toEqual([
      'turn.started',
      'turn.error',
    ])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('resolves cancelled turns when requirePage later rejects', async () => {
    vi.useFakeTimers()
    const gate = deferred()
    const agent = createAgent(() => gate.promise)
    const view = sender()
    const request = {
      sessionId: 'doc-cancel',
      turnId: 'turn-cancel',
      role: 'tutor' as const,
      prompt: '解释',
      selection: { documentId: 'doc-cancel', page: 1, exactQuote: '原句' },
    }
    const starting = agent['agent.startTurn'](request, view as unknown as WebContents)
    expect(
      await agent['agent.cancelTurn'](request, view as unknown as WebContents),
    ).toEqual({ turnId: request.turnId, cancelled: true })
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
    expect(vi.getTimerCount()).toBe(0)
  })
})
