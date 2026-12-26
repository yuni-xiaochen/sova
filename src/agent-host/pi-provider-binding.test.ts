import { createServer, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import type { AgentStreamEvent, AgentTurnRequest } from '../shared/agent.ts'
import { PiAgentProvider } from './pi-provider.ts'
import type { AgentToolStorage } from './tools.ts'

const servers: Array<() => Promise<void>> = []

afterEach(async () => {
  for (const close of servers.splice(0)) await close()
})

interface CapturedRequest {
  body: {
    messages: Array<{ role: string; content?: unknown; tool_calls?: unknown[]; tool_call_id?: string }>
  }
}

type Handler = (
  request: CapturedRequest,
  response: ServerResponse,
  index: number,
) => void | Promise<void>

async function startMockServer(handler: Handler) {
  const requests: CapturedRequest[] = []
  const server = createServer((req, res) => {
    if (req.method !== 'POST' || !req.url?.endsWith('/chat/completions')) {
      res.writeHead(404)
      res.end()
      return
    }
    let raw = ''
    req.setEncoding('utf8')
    req.on('data', (chunk: string) => {
      raw += chunk
    })
    req.on('end', () => {
      const captured: CapturedRequest = { body: JSON.parse(raw) }
      requests.push(captured)
      Promise.resolve()
        .then(() => handler(captured, res, requests.length - 1))
        .catch(() => {
          try {
            res.end()
          } catch {}
        })
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  const close = () =>
    new Promise<void>((resolve) => {
      server.closeAllConnections()
      server.close(() => resolve())
    })
  servers.push(close)
  return { url: `http://127.0.0.1:${port}/v1`, requests }
}

function chunk(delta: Record<string, unknown>, finishReason: string | null = null) {
  return {
    id: 'chatcmpl-binding',
    object: 'chat.completion.chunk',
    created: 1_700_000_000,
    model: 'mock-model',
    choices: [{ index: 0, delta, finish_reason: finishReason }],
  }
}

function sendSse(response: ServerResponse, chunks: unknown[], done = true) {
  response.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
  })
  for (const item of chunks) response.write(`data: ${JSON.stringify(item)}\n\n`)
  if (done) {
    response.write('data: [DONE]\n\n')
    response.end()
  }
}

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

function turnRequest(overrides: Partial<AgentTurnRequest> = {}): AgentTurnRequest {
  return {
    sessionId: 'session-1',
    turnId: 'turn-1',
    role: 'tutor',
    prompt: '请解释这一页',
    ...overrides,
  }
}

async function collect(stream: AsyncIterable<AgentStreamEvent>) {
  const events: AgentStreamEvent[] = []
  for await (const event of stream) events.push(event)
  return events
}

const options = (baseUrl: string, apiKey?: string) => ({
  providerId: 'openai-compatible' as const,
  config: { label: 'Mock', baseUrl, model: 'mock-model' },
  ...(apiKey !== undefined ? { apiKey } : {}),
})

function providerWith(storage: AgentToolStorage = emptyStorage) {
  return new PiAgentProvider({ storage })
}

describe('sessionId immutable document binding lifecycle', () => {
  it('does not let failed preflight sessions evict an existing document binding or history', async () => {
    const server = await startMockServer((_request, response, index) => {
      sendSse(response, [
        chunk({ role: 'assistant', content: `回答 ${index + 1}` }),
        chunk({}, 'stop'),
      ])
    })
    const provider = providerWith()
    const first = await collect(
      provider.streamTurn(
        turnRequest({
          sessionId: 'session-keep',
          turnId: 'keep-1',
          prompt: '问文档A',
          documentId: 'doc-a',
        }),
        undefined,
        options(server.url, 'sk-keep-key'),
      ),
    )
    expect(first.at(-1)?.type).toBe('turn.completed')
    expect(server.requests).toHaveLength(1)

    for (let index = 0; index < 128; index++) {
      const failed = await collect(
        provider.streamTurn(
          turnRequest({
            sessionId: `failed-${index}`,
            turnId: `failed-turn-${index}`,
            prompt: '缺少密钥',
            documentId: `doc-failed-${index}`,
          }),
          undefined,
          options(server.url),
        ),
      )
      expect(failed.at(-1)).toMatchObject({ type: 'turn.error', code: 'PROVIDER_ERROR' })
    }
    expect(server.requests).toHaveLength(1)

    const conflict = await collect(
      provider.streamTurn(
        turnRequest({
          sessionId: 'session-keep',
          turnId: 'keep-2',
          prompt: '问文档B',
          documentId: 'doc-b',
        }),
        undefined,
        options(server.url, 'sk-keep-key'),
      ),
    )
    expect(conflict.at(-1)).toMatchObject({ type: 'turn.error', code: 'CONFLICT' })
    expect(server.requests).toHaveLength(1)

    provider.clearDocumentSessions(['doc-a'])
    const rebound = await collect(
      provider.streamTurn(
        turnRequest({
          sessionId: 'session-keep',
          turnId: 'keep-3',
          prompt: '绑定文档B',
          documentId: 'doc-b',
        }),
        undefined,
        options(server.url, 'sk-keep-key'),
      ),
    )
    expect(rebound.at(-1)?.type).toBe('turn.completed')
    expect(server.requests).toHaveLength(2)
    const history = JSON.stringify(
      server.requests[1]!.body.messages.filter((message) => message.role !== 'system'),
    )
    expect(history).toContain('绑定文档B')
    expect(history).not.toContain('问文档A')
  }, 30_000)

  it('evicts history together with its immutable binding when the session cap is exceeded', async () => {
    const server = await startMockServer((_request, response, index) => {
      sendSse(response, [
        chunk({ role: 'assistant', content: `回答 ${index + 1}` }),
        chunk({}, 'stop'),
      ])
    })
    const provider = new PiAgentProvider({ storage: emptyStorage, maxSessions: 2 })
    const run = (sessionId: string, turnId: string, prompt: string, documentId: string) =>
      collect(
        provider.streamTurn(
          turnRequest({ sessionId, turnId, prompt, documentId }),
          undefined,
          options(server.url, 'sk-cap-key'),
        ),
      )
    expect((await run('cap-1', 'cap-1-turn', '旧问题A', 'doc-a')).at(-1)?.type).toBe(
      'turn.completed',
    )
    expect((await run('cap-2', 'cap-2-turn', '问题2', 'doc-a')).at(-1)?.type).toBe(
      'turn.completed',
    )
    expect((await run('cap-3', 'cap-3-turn', '问题3', 'doc-c')).at(-1)?.type).toBe(
      'turn.completed',
    )

    const evicted = await run('cap-1', 'cap-1-next', '绑定文档B', 'doc-b')
    expect(evicted.at(-1)?.type).toBe('turn.completed')
    const evictedHistory = JSON.stringify(
      server.requests.at(-1)!.body.messages.filter((message) => message.role !== 'system'),
    )
    expect(evictedHistory).toContain('绑定文档B')
    expect(evictedHistory).not.toContain('旧问题A')

    const retainedConflict = await run('cap-3', 'cap-3-conflict', '换文档', 'doc-b')
    expect(retainedConflict.at(-1)).toMatchObject({ type: 'turn.error', code: 'CONFLICT' })
  }, 20_000)

  it('releases bindings for failed turns that never produced history', async () => {
    const server = await startMockServer((_request, response, index) => {
      if (index === 0) {
        sendSse(response, [])
        return
      }
      sendSse(response, [
        chunk({ role: 'assistant', content: '文档B回答' }),
        chunk({}, 'stop'),
      ])
    })
    const provider = providerWith()
    const failed = await collect(
      provider.streamTurn(
        turnRequest({
          sessionId: 'session-no-history',
          turnId: 'no-history-1',
          prompt: '空流失败',
          documentId: 'doc-a',
        }),
        undefined,
        options(server.url, 'sk-no-history-key'),
      ),
    )
    expect(failed.at(-1)).toMatchObject({ type: 'turn.error', code: 'PROVIDER_ERROR' })
    const rebound = await collect(
      provider.streamTurn(
        turnRequest({
          sessionId: 'session-no-history',
          turnId: 'no-history-2',
          prompt: '改用文档B',
          documentId: 'doc-b',
        }),
        undefined,
        options(server.url, 'sk-no-history-key'),
      ),
    )
    expect(rebound.at(-1)?.type).toBe('turn.completed')
    const history = JSON.stringify(
      server.requests[1]!.body.messages.filter((message) => message.role !== 'system'),
    )
    expect(history).toContain('改用文档B')
    expect(history).not.toContain('空流失败')
  }, 20_000)
})
