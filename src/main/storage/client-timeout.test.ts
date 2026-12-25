import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'
import { createStorageClient } from './client.ts'

const fake = vi.hoisted(() => ({ instances: [], behavior: null, throwNextRequest: false }))

type FakeBehavior = (message: any, worker: FakeWorkerLike) => void

interface FakeWorkerLike extends EventEmitter {
  messages: Record<string, unknown>[]
  behavior?: FakeBehavior
  terminated: boolean
  terminate: ReturnType<typeof vi.fn>
}

vi.mock('node:worker_threads', async (original) => {
  const actual = await original<typeof import('node:worker_threads')>()
  const { EventEmitter: Emitter } = await import('node:events')
  const state = fake as {
    instances: FakeWorkerLike[]
    behavior: FakeBehavior | null
    throwNextRequest: boolean
  }
  class FakeWorker extends Emitter implements FakeWorkerLike {
    messages: Record<string, unknown>[] = []
    behavior?: FakeBehavior
    terminated = false
    terminate = vi.fn(async () => {
      this.terminated = true
      return 0
    })
    constructor() {
      super()
      state.instances.push(this)
    }
    postMessage(message: Record<string, unknown>) {
      this.messages.push(message)
      if (state.throwNextRequest && message.type === 'request') {
        state.throwNextRequest = false
        throw new Error('port closed')
      }
      ;(this.behavior ?? state.behavior)?.(message, this)
    }
  }
  return { ...actual, Worker: FakeWorker }
})

describe('storage client shutdown bounds', () => {
  const state = fake as {
    instances: FakeWorkerLike[]
    behavior: FakeBehavior | null
    throwNextRequest: boolean
  }

  it('rejects hung requests, terminates the worker and resolves within the close timeout', async () => {
    state.instances.length = 0
    state.behavior = null
    const client = createStorageClient({ dbPath: ':memory:' })
    const worker = state.instances[0]!
    const pending = client.listSpaces()
    const captured = pending.catch((error) => error)
    const start = Date.now()
    await client.close(60)
    const elapsed = Date.now() - start
    expect(elapsed).toBeLessThan(1000)
    expect(worker.terminated).toBe(true)
    const error = await captured
    expect(error).toMatchObject({ error: { code: 'STORAGE_ERROR' } })
    await client.close()
    expect(worker.terminate).toHaveBeenCalledTimes(1)
  })

  it('bounds close when the close handshake itself never responds', async () => {
    state.instances.length = 0
    state.behavior = null
    const client = createStorageClient({ dbPath: ':memory:' })
    const worker = state.instances[0]!
    worker.behavior = (message, target) => {
      if (message.type === 'request') {
        setImmediate(() =>
          target.emit('message', { type: 'response', id: message.id, ok: true, result: [] }),
        )
      }
    }
    expect(await client.listSpaces()).toEqual([])
    const start = Date.now()
    await client.close(50)
    expect(Date.now() - start).toBeLessThan(1000)
    expect(worker.terminated).toBe(true)
  })

  it('respawns once after a fatal startup failure and retries on demand', async () => {
    state.instances.length = 0
    state.behavior = null
    const client = createStorageClient({ dbPath: ':memory:' })
    const first = state.instances[0]!
    first.behavior = (message, target) => {
      if (message.type === 'request') {
        setImmediate(() =>
          target.emit('message', {
            type: 'fatal',
            error: { code: 'STORAGE_ERROR', message: 'Cannot open local storage' },
          }),
        )
      }
    }
    const failing = client.listSpaces()
    const [firstResult, secondResult] = await Promise.allSettled([failing, client.listSpaces()])
    expect(firstResult.status).toBe('rejected')
    expect(secondResult.status).toBe('rejected')
    expect(state.instances).toHaveLength(1)
    expect(first.terminated).toBe(true)

    state.behavior = (message, target) => {
      if (message.type === 'request') {
        target.emit('message', { type: 'response', id: message.id, ok: true, result: [] })
      }
    }
    const call = client.listSpaces()
    expect(state.instances).toHaveLength(2)
    const worker = state.instances[1]!
    await expect(call).resolves.toEqual([])
    expect(worker).not.toBe(first)
    await client.close(50)
  })

  it('rejects every pending request and respawns when postMessage throws synchronously', async () => {
    state.instances.length = 0
    state.behavior = null
    state.throwNextRequest = false
    const client = createStorageClient({ dbPath: ':memory:' })
    const first = state.instances[0]!
    const pendingA = client.listSpaces()
    const capturedA = pendingA.catch((error) => error)
    state.throwNextRequest = true
    const pendingB = client.listSpaces()
    const capturedB = pendingB.catch((error) => error)
    expect(await capturedA).toMatchObject({ error: { code: 'STORAGE_ERROR' } })
    expect(await capturedB).toMatchObject({ error: { code: 'STORAGE_ERROR' } })
    expect(first.terminated).toBe(true)

    state.behavior = (message, target) => {
      if (message.type === 'request') {
        target.emit('message', { type: 'response', id: message.id, ok: true, result: [] })
      }
      if (message.type === 'close') {
        target.emit('message', { type: 'response', id: message.id, ok: true, result: null })
      }
    }
    const next = client.listSpaces()
    expect(state.instances).toHaveLength(2)
    await expect(next).resolves.toEqual([])
    await client.close(100)
  })
})
