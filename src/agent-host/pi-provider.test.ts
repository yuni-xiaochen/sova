import { createHash } from 'node:crypto'
import { createServer, type ServerResponse } from 'node:http'
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { AgentStreamEvent, AgentTurnRequest } from '../shared/agent.ts'
import type { StudyDocument } from '../shared/document.ts'
import { buildTextPdf } from './pdf-fixtures.ts'
import { PiAgentProvider } from './pi-provider.ts'
import type { AgentToolStorage } from './tools.ts'

const workerUrl = new URL('./pdf-text-worker.ts', import.meta.url)
const servers: Array<() => Promise<void>> = []
const directories: string[] = []

afterEach(async () => {
  for (const close of servers.splice(0)) await close()
  for (const dir of directories.splice(0)) await rm(dir, { recursive: true, force: true })
})

interface CapturedRequest {
  headers: Record<string, string | string[] | undefined>
  body: {
    model: string
    stream?: boolean
    messages: Array<{ role: string; content?: unknown; tool_calls?: unknown[]; tool_call_id?: string }>
    tools?: Array<{ type: string; function: { name: string; description: string; parameters: unknown } }>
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
      const captured: CapturedRequest = { headers: req.headers, body: JSON.parse(raw) }
      requests.push(captured)
      Promise.resolve()
        .then(() => handler(captured, res, requests.length - 1))
        .catch(() => {
          try {
            res.end()
          } catch {
            // The client may already have aborted the request.
          }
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
  return { url: `http://127.0.0.1:${port}/v1`, requests, close }
}

function chunk(
  delta: Record<string, unknown>,
  finishReason: string | null = null,
  model = 'mock-model',
) {
  return {
    id: 'chatcmpl-mock',
    object: 'chat.completion.chunk',
    created: 1_700_000_000,
    model,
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

function makeStorage(document: StudyDocument): AgentToolStorage {
  return {
    async getDocumentFile(id) {
      return id === document.id
        ? { id: document.id, filePath: document.filePath, contentHash: document.contentHash }
        : null
    },
    async listDocuments() {
      return [document]
    },
    async searchCards() {
      return []
    },
  }
}

function emptyStorage(): AgentToolStorage {
  return {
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

const options = (
  baseUrl: string,
  apiKey?: string,
  providerId: 'deepseek' | 'openai-compatible' = 'openai-compatible',
) => ({
  providerId,
  config: { label: 'Mock', baseUrl, model: 'mock-model' },
  ...(apiKey !== undefined ? { apiKey } : {}),
})

function providerWith(storage: AgentToolStorage = emptyStorage()) {
  return new PiAgentProvider({ storage, pdf: { workerUrl } })
}

describe('PiAgentProvider against a local OpenAI-compatible SSE server', () => {
  it('streams thinking and text deltas with the role tools and a single terminal event', async () => {
    const server = await startMockServer((_request, response) => {
      sendSse(response, [
        chunk({ role: 'assistant', content: '' }),
        chunk({ reasoning_content: '先读题再解释' }),
        chunk({ content: '你好' }),
        chunk({ content: '，世界' }),
        chunk({}, 'stop'),
      ])
    })
    const provider = providerWith()
    const events = await collect(
      provider.streamTurn(turnRequest(), undefined, options(server.url, 'sk-test-key')),
    )
    expect(events.map((event) => event.type)).toEqual([
      'turn.started',
      'delta.thinking',
      'delta.text',
      'delta.text',
      'turn.completed',
    ])
    expect(events.filter((event) => event.type === 'delta.thinking')[0]).toMatchObject({
      text: '先读题再解释',
    })
    expect(events.filter((event) => event.type === 'delta.text')).toMatchObject([
      { text: '你好' },
      { text: '，世界' },
    ])
    expect(server.requests).toHaveLength(1)
    const request = server.requests[0]!
    expect(request.headers.authorization).toBe('Bearer sk-test-key')
    expect(request.body.model).toBe('mock-model')
    expect(request.body.stream).toBe(true)
    expect(request.body.messages[0]).toMatchObject({ role: 'system' })
    expect(String(request.body.messages[0]!.content)).toContain('伴读助教')
    expect(request.body.tools?.map((tool) => tool.function.name)).toEqual([
      'read_document_context',
      'create_knowledge_card',
    ])
  })

  it('runs custom tool calls end-to-end and feeds tool results back to the model', async () => {
    // Import stores canonical paths; resolve Windows 8.3 short temp dirs (RUNNER~1) like production.
    const dir = await realpath(await mkdtemp(join(tmpdir(), 'sova-pi-')))
    directories.push(dir)
    const bytes = buildTextPdf(['Gradient descent formula theta update'])
    const filePath = join(dir, 'optimization.pdf')
    await writeFile(filePath, bytes)
    const document: StudyDocument = {
      id: 'doc-tools',
      spaceId: 'space',
      title: '优化讲义',
      kind: 'pdf',
      filePath,
      contentHash: createHash('sha256').update(bytes).digest('hex'),
      pageCount: 1,
      lastReadPage: 1,
      tags: [],
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    }
    const server = await startMockServer((_request, response, index) => {
      if (index === 0) {
        sendSse(response, [
          chunk({
            role: 'assistant',
            content: null,
            tool_calls: [
              {
                index: 0,
                id: 'call-read',
                type: 'function',
                function: {
                  name: 'read_document_context',
                  arguments: JSON.stringify({ page: 1, radius: 0 }),
                },
              },
            ],
          }),
          chunk({}, 'tool_calls'),
        ])
        return
      }
      if (index === 1) {
        sendSse(response, [
          chunk({
            role: 'assistant',
            content: null,
            tool_calls: [
              {
                index: 0,
                id: 'call-card',
                type: 'function',
                function: {
                  name: 'create_knowledge_card',
                  arguments: JSON.stringify({
                    title: '梯度下降',
                    body: '更新规则为 $\\theta_{t+1}=\\theta_t-\\eta\\nabla L$。',
                    tags: ['数学'],
                    sourceQuote: 'Gradient descent formula',
                  }),
                },
              },
            ],
          }),
          chunk({}, 'tool_calls'),
        ])
        return
      }
      sendSse(response, [
        chunk({ role: 'assistant', content: '已结合第 1 页原文整理完毕。' }),
        chunk({}, 'stop'),
      ])
    })
    const provider = providerWith(makeStorage(document))
    const selection = {
      documentId: 'doc-tools',
      page: 1,
      exactQuote: 'Gradient descent formula',
    }
    const events = await collect(
      provider.streamTurn(
        turnRequest({
          role: 'tutor',
          prompt: '解释并做成卡片',
          documentId: 'doc-tools',
          currentPage: 1,
          selection,
        }),
        undefined,
        options(server.url, 'sk-tools-key'),
      ),
    )
    expect(server.requests).toHaveLength(3)
    const toolEvents = events.filter(
      (event) => event.type === 'tool.started' || event.type === 'tool.completed',
    )
    expect(toolEvents).toEqual([
      {
        type: 'tool.started',
        turnId: 'turn-1',
        toolCallId: 'tool-1',
        toolName: 'read_document_context',
        summary: '读取第 1 页',
      },
      {
        type: 'tool.completed',
        turnId: 'turn-1',
        toolCallId: 'tool-1',
        toolName: 'read_document_context',
        ok: true,
        summary: '读取第 1 页',
      },
      {
        type: 'tool.started',
        turnId: 'turn-1',
        toolCallId: 'tool-2',
        toolName: 'create_knowledge_card',
        summary: '生成卡片草稿：梯度下降',
      },
      {
        type: 'tool.completed',
        turnId: 'turn-1',
        toolCallId: 'tool-2',
        toolName: 'create_knowledge_card',
        ok: true,
        summary: '生成卡片草稿：梯度下降',
      },
    ])
    const citation = events.find((event) => event.type === 'citation.added')
    expect(citation).toMatchObject({
      type: 'citation.added',
      citation: {
        label: '优化讲义 P.1',
        anchor: { documentId: 'doc-tools', page: 1 },
      },
    })
    const card = events.find((event) => event.type === 'card.suggested')
    expect(card).toMatchObject({
      type: 'card.suggested',
      draft: {
        title: '梯度下降',
        tags: ['数学'],
        source: {
          documentId: 'doc-tools',
          documentTitle: '优化讲义',
          page: 1,
          exactQuote: 'Gradient descent formula',
          quote: 'Gradient descent formula',
        },
      },
    })
    expect(events.at(-1)?.type).toBe('turn.completed')
    expect(events.filter((event) => event.type === 'turn.completed')).toHaveLength(1)
    expect(events.some((event) => event.type === 'turn.error')).toBe(false)
    const firstFollowUp = server.requests[1]!.body.messages
    expect(firstFollowUp.some((message) => message.role === 'tool')).toBe(true)
    expect(JSON.stringify(firstFollowUp.at(-1))).toContain('Gradient descent formula theta update')
    const secondFollowUp = server.requests[2]!.body.messages
    expect(JSON.stringify(secondFollowUp.at(-1))).toContain('梯度下降')
    expect(JSON.stringify(secondFollowUp.at(-1))).toContain('草稿')
    expect(
      events.filter((event) => event.type === 'delta.text').map((event) => (event as { text: string }).text),
    ).toEqual(['已结合第 1 页原文整理完毕。'])
  }, 30_000)

  it('aborts mid-stream, emits CANCELLED, and keeps the same session usable without polluted history', async () => {
    const server = await startMockServer((_request, response, index) => {
      if (index === 0) {
        response.writeHead(200, {
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive',
        })
        response.write(
          `data: ${JSON.stringify(chunk({ role: 'assistant', content: '第一段输出' }))}\n\n`,
        )
        return
      }
      sendSse(response, [
        chunk({ role: 'assistant', content: '恢复后回答成功' }),
        chunk({}, 'stop'),
      ])
    })
    const provider = providerWith()
    const controller = new AbortController()
    const events: AgentStreamEvent[] = []
    for await (const event of provider.streamTurn(
      turnRequest({ sessionId: 'session-abort', turnId: 'turn-abort', prompt: '第一次提问' }),
      controller.signal,
      options(server.url, 'sk-abort-key'),
    )) {
      events.push(event)
      if (event.type === 'delta.text') controller.abort()
    }
    expect(events.some((event) => event.type === 'delta.text')).toBe(true)
    const errors = events.filter((event) => event.type === 'turn.error')
    expect(errors).toHaveLength(1)
    expect(errors[0]).toMatchObject({ type: 'turn.error', code: 'CANCELLED' })
    expect(events.filter((event) => event.type === 'turn.completed')).toHaveLength(0)

    const followUp = await collect(
      provider.streamTurn(
        turnRequest({ sessionId: 'session-abort', turnId: 'turn-next', prompt: '继续提问' }),
        undefined,
        options(server.url, 'sk-abort-key'),
      ),
    )
    expect(followUp.map((event) => event.type)).toEqual([
      'turn.started',
      'delta.text',
      'turn.completed',
    ])
    expect(server.requests).toHaveLength(2)
    const nextMessages = server.requests[1]!.body.messages.filter(
      (message) => message.role !== 'system',
    )
    expect(nextMessages).toHaveLength(1)
    expect(nextMessages[0]).toMatchObject({ role: 'user' })
    expect(JSON.stringify(nextMessages[0])).toContain('继续提问')
    expect(JSON.stringify(nextMessages)).not.toContain('第一次提问')
  }, 20_000)

  it('sanitizes provider errors before emitting turn.error and never echoes the API key', async () => {
    const secret = 'sk-super-secret-123456'
    const server = await startMockServer((_request, response) => {
      response.writeHead(401, { 'Content-Type': 'application/json' })
      response.end(
        JSON.stringify({
          error: {
            message: `Invalid API key ${secret} for C:\\Users\\Alice\\sova\\settings.json`,
          },
        }),
      )
    })
    const provider = providerWith()
    const events = await collect(
      provider.streamTurn(turnRequest({ turnId: 'turn-error' }), undefined, options(server.url, secret)),
    )
    expect(events.map((event) => event.type)).toEqual(['turn.started', 'turn.error'])
    const error = events[1] as Extract<AgentStreamEvent, { type: 'turn.error' }>
    expect(error.code).toBe('PROVIDER_ERROR')
    expect(error.message).not.toContain(secret)
    expect(error.message).not.toContain('C:\\Users\\Alice')
    expect(error.message).not.toContain('Alice')
  }, 20_000)

  it('fails fast without a request when the API key is missing or the base URL is invalid', async () => {
    const server = await startMockServer((_request, response) => {
      sendSse(response, [chunk({ role: 'assistant', content: 'unexpected' }), chunk({}, 'stop')])
    })
    const missingKey = await collect(
      providerWith().streamTurn(turnRequest({ turnId: 'no-key' }), undefined, options(server.url)),
    )
    expect(missingKey.map((event) => event.type)).toEqual(['turn.started', 'turn.error'])
    expect(missingKey[1]).toMatchObject({ code: 'PROVIDER_ERROR' })
    expect((missingKey[1] as { message: string }).message).toContain('API Key')

    const badUrl = await collect(
      providerWith().streamTurn(
        turnRequest({ turnId: 'bad-url' }),
        undefined,
        options('file:///etc/passwd', 'sk-key'),
      ),
    )
    expect(badUrl.map((event) => event.type)).toEqual(['turn.started', 'turn.error'])
    expect(badUrl[1]).toMatchObject({ code: 'PROVIDER_ERROR' })
    expect((badUrl[1] as { message: string }).message).not.toContain('/etc/passwd')
    expect(server.requests).toHaveLength(0)
  })

  it('keeps history across role switches and switches system prompt and mounted tools', async () => {
    const server = await startMockServer((_request, response, index) => {
      sendSse(response, [
        chunk({ role: 'assistant', content: `回答 ${index + 1}` }),
        chunk({}, 'stop'),
      ])
    })
    const provider = providerWith()
    const first = await collect(
      provider.streamTurn(
        turnRequest({ sessionId: 'session-role', turnId: 'r1', role: 'tutor', prompt: '第一问' }),
        undefined,
        options(server.url, 'sk-history-key'),
      ),
    )
    expect(first.at(-1)?.type).toBe('turn.completed')
    const second = await collect(
      provider.streamTurn(
        turnRequest({ sessionId: 'session-role', turnId: 'r2', role: 'researcher', prompt: '第二问' }),
        undefined,
        options(server.url, 'sk-history-key'),
      ),
    )
    expect(second.at(-1)?.type).toBe('turn.completed')
    expect(server.requests).toHaveLength(2)
    const secondRequest = server.requests[1]!
    expect(String(secondRequest.body.messages[0]!.content)).toContain('科研助手')
    expect(secondRequest.body.tools?.map((tool) => tool.function.name)).toEqual([
      'read_document_context',
      'search_cards',
    ])
    const roles = secondRequest.body.messages.filter((message) => message.role !== 'system').map((m) => m.role)
    expect(roles).toEqual(['user', 'assistant', 'user'])
    expect(JSON.stringify(secondRequest.body.messages)).toContain('第一问')
    expect(JSON.stringify(secondRequest.body.messages)).toContain('回答 1')
  })

  it('bounds in-memory history to the last 10 completed turns and releases it on clear', async () => {
    const server = await startMockServer((_request, response, index) => {
      sendSse(response, [
        chunk({ role: 'assistant', content: `回答 ${index + 1}` }),
        chunk({}, 'stop'),
      ])
    })
    const provider = providerWith()
    for (let turn = 0; turn < 12; turn++) {
      const events = await collect(
        provider.streamTurn(
          turnRequest({
            sessionId: 'session-bound',
            turnId: `turn-${turn}`,
            prompt: `问题 ${turn}`,
            documentId: 'doc-bound',
          }),
          undefined,
          options(server.url, 'sk-bound-key'),
        ),
      )
      expect(events.at(-1)?.type).toBe('turn.completed')
    }
    const bounded = server.requests[11]!.body.messages.filter((m) => m.role !== 'system')
    expect(bounded).toHaveLength(21)
    expect(JSON.stringify(bounded)).not.toContain('问题 0')
    expect(JSON.stringify(bounded)).toContain('问题 1')
    expect(JSON.stringify(bounded)).toContain('问题 11')

    provider.clearDocumentSessions(['doc-bound'])
    const afterClear = await collect(
      provider.streamTurn(
        turnRequest({
          sessionId: 'session-bound',
          turnId: 'turn-clear',
          prompt: '清空后的问题',
          documentId: 'doc-bound',
        }),
        undefined,
        options(server.url, 'sk-bound-key'),
      ),
    )
    expect(afterClear.at(-1)?.type).toBe('turn.completed')
    const clearedMessages = server.requests[12]!.body.messages.filter((m) => m.role !== 'system')
    expect(clearedMessages).toHaveLength(1)
    expect(JSON.stringify(clearedMessages)).toContain('清空后的问题')
    expect(JSON.stringify(clearedMessages)).not.toContain('问题 11')

    const fresh = await collect(
      provider.streamTurn(
        turnRequest({
          sessionId: 'session-bound#1',
          turnId: 'turn-fresh',
          prompt: '新会话提问',
          documentId: 'doc-bound',
        }),
        undefined,
        options(server.url, 'sk-bound-key'),
      ),
    )
    expect(fresh.at(-1)?.type).toBe('turn.completed')
    const freshMessages = server.requests[13]!.body.messages.filter((m) => m.role !== 'system')
    expect(freshMessages).toHaveLength(1)
    expect(JSON.stringify(freshMessages)).toContain('新会话提问')

    const oldAgain = await collect(
      provider.streamTurn(
        turnRequest({
          sessionId: 'session-bound',
          turnId: 'turn-old-again',
          prompt: '旧会话重新进入',
          documentId: 'doc-bound',
        }),
        undefined,
        options(server.url, 'sk-bound-key'),
      ),
    )
    expect(oldAgain.at(-1)?.type).toBe('turn.completed')
    const oldAgainMessages = server.requests[14]!.body.messages.filter((m) => m.role !== 'system')
    expect(oldAgainMessages).toHaveLength(3)
    expect(JSON.stringify(oldAgainMessages)).toContain('清空后的问题')
    expect(JSON.stringify(oldAgainMessages)).toContain('旧会话重新进入')
    expect(JSON.stringify(oldAgainMessages)).not.toContain('新会话提问')

    provider.clearSession('session-bound')
    const afterClearSession = await collect(
      provider.streamTurn(
        turnRequest({
          sessionId: 'session-bound',
          turnId: 'turn-after-clear-session',
          prompt: '清空会话后',
          documentId: 'doc-bound',
        }),
        undefined,
        options(server.url, 'sk-bound-key'),
      ),
    )
    expect(afterClearSession.at(-1)?.type).toBe('turn.completed')
    const afterClearMessages = server.requests[15]!.body.messages.filter(
      (m) => m.role !== 'system',
    )
    expect(afterClearMessages).toHaveLength(1)
    expect(JSON.stringify(afterClearMessages)).toContain('清空会话后')
    expect(JSON.stringify(afterClearMessages)).not.toContain('旧会话重新进入')
  }, 20_000)
})

describe('sessionId immutable document binding', () => {
  it('rejects reusing a session across documents and clears bindings on document/session cleanup', async () => {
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
          sessionId: 'session-bind',
          turnId: 'bind-1',
          prompt: '问A',
          documentId: 'doc-a',
        }),
        undefined,
        options(server.url, 'sk-bind-key'),
      ),
    )
    expect(first.at(-1)?.type).toBe('turn.completed')
    expect(server.requests).toHaveLength(1)

    const conflict = await collect(
      provider.streamTurn(
        turnRequest({
          sessionId: 'session-bind',
          turnId: 'bind-2',
          prompt: '问B',
          documentId: 'doc-b',
        }),
        undefined,
        options(server.url, 'sk-bind-key'),
      ),
    )
    expect(conflict.map((event) => event.type)).toEqual(['turn.started', 'turn.error'])
    expect(conflict[1]).toMatchObject({ code: 'CONFLICT' })
    expect(server.requests).toHaveLength(1)

    const sameDocument = await collect(
      provider.streamTurn(
        turnRequest({
          sessionId: 'session-bind',
          turnId: 'bind-3',
          prompt: '再问A',
          documentId: 'doc-a',
        }),
        undefined,
        options(server.url, 'sk-bind-key'),
      ),
    )
    expect(sameDocument.at(-1)?.type).toBe('turn.completed')
    expect(JSON.stringify(server.requests[1]!.body.messages)).toContain('问A')

    provider.clearDocumentSessions(['doc-a'])
    const rebind = await collect(
      provider.streamTurn(
        turnRequest({
          sessionId: 'session-bind',
          turnId: 'bind-4',
          prompt: '问B',
          documentId: 'doc-b',
        }),
        undefined,
        options(server.url, 'sk-bind-key'),
      ),
    )
    expect(rebind.at(-1)?.type).toBe('turn.completed')
    const rebindMessages = server.requests[2]!.body.messages.filter(
      (message) => message.role !== 'system',
    )
    expect(rebindMessages).toHaveLength(1)
    expect(JSON.stringify(rebindMessages)).toContain('问B')
    expect(JSON.stringify(rebindMessages)).not.toContain('问A')

    const nullBound = await collect(
      provider.streamTurn(
        turnRequest({ sessionId: 'session-null', turnId: 'null-1', prompt: '无文档提问' }),
        undefined,
        options(server.url, 'sk-bind-key'),
      ),
    )
    expect(nullBound.at(-1)?.type).toBe('turn.completed')
    const nullConflict = await collect(
      provider.streamTurn(
        turnRequest({
          sessionId: 'session-null',
          turnId: 'null-2',
          prompt: '换文档',
          documentId: 'doc-a',
        }),
        undefined,
        options(server.url, 'sk-bind-key'),
      ),
    )
    expect(nullConflict.at(-1)).toMatchObject({ type: 'turn.error', code: 'CONFLICT' })
    provider.clearSession('session-null')
    const nullRebind = await collect(
      provider.streamTurn(
        turnRequest({
          sessionId: 'session-null',
          turnId: 'null-3',
          prompt: '重新绑定',
          documentId: 'doc-a',
        }),
        undefined,
        options(server.url, 'sk-bind-key'),
      ),
    )
    expect(nullRebind.at(-1)?.type).toBe('turn.completed')
  }, 20_000)

  it('keeps a session bound to its first document even when another session reads the same document', async () => {
    const server = await startMockServer((_request, response, index) => {
      sendSse(response, [
        chunk({ role: 'assistant', content: `回答 ${index + 1}` }),
        chunk({}, 'stop'),
      ])
    })
    const provider = providerWith()
    const run = (sessionId: string, turnId: string, prompt: string, documentId: string) =>
      collect(
        provider.streamTurn(
          turnRequest({ sessionId, turnId, prompt, documentId }),
          undefined,
          options(server.url, 'sk-bind-key'),
        ),
      )
    expect((await run('session-one', 'one-1', '问A', 'doc-a')).at(-1)?.type).toBe('turn.completed')
    expect((await run('session-two', 'two-1', '另一个会话', 'doc-a')).at(-1)?.type).toBe(
      'turn.completed',
    )
    const conflict = await run('session-one', 'one-2', '问B', 'doc-b')
    expect(conflict.at(-1)).toMatchObject({ type: 'turn.error', code: 'CONFLICT' })
    expect(server.requests).toHaveLength(2)
    const stillSameDocument = await run('session-one', 'one-3', '继续问A', 'doc-a')
    expect(stillSameDocument.at(-1)?.type).toBe('turn.completed')
    const history = JSON.stringify(server.requests[2]!.body.messages)
    expect(history).toContain('问A')
    expect(history).not.toContain('另一个会话')
  }, 20_000)
})
