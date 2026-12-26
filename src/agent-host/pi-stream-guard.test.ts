import { createServer, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentStreamEvent, AgentTurnRequest } from '../shared/agent.ts'
import { PiAgentProvider } from './pi-provider.ts'
import type { AgentToolStorage } from './tools.ts'

const servers: Array<() => Promise<void>> = []

afterEach(async () => {
  vi.restoreAllMocks()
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
    id: 'chatcmpl-guard',
    object: 'chat.completion.chunk',
    created: 1_700_000_000,
    model: 'mock-model',
    choices: [{ index: 0, delta, finish_reason: finishReason }],
  }
}

function startSse(response: ServerResponse) {
  response.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
  })
}

function writeChunk(response: ServerResponse, value: unknown) {
  response.write(`data: ${JSON.stringify(value)}\n\n`)
}

function sendSse(response: ServerResponse, chunks: unknown[], done = true) {
  startSse(response)
  for (const item of chunks) writeChunk(response, item)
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

const turnOptions = (baseUrl: string, apiKey?: string) => ({
  providerId: 'openai-compatible' as const,
  config: { label: 'Mock', baseUrl, model: 'mock-model' },
  ...(apiKey !== undefined ? { apiKey } : {}),
})

function turnRequest(overrides: Partial<AgentTurnRequest> = {}): AgentTurnRequest {
  return {
    sessionId: 'session-guard',
    turnId: 'turn-1',
    role: 'tutor',
    prompt: '请回答',
    ...overrides,
  }
}

async function collect(stream: AsyncIterable<AgentStreamEvent>) {
  const events: AgentStreamEvent[] = []
  for await (const event of stream) events.push(event)
  return events
}

describe('OpenAI-compatible transport termination verification', () => {
  it('fails empty and truncated SSE streams as PROVIDER_ERROR without polluting history', async () => {
    const server = await startMockServer((_request, response, index) => {
      if (index === 0) {
        // Empty 200 SSE with only [DONE]
        startSse(response)
        response.write('data: [DONE]\n\n')
        response.end()
        return
      }
      if (index === 1) {
        // Text delta followed by unexpected EOF with no finish_reason and no [DONE]
        startSse(response)
        writeChunk(response, chunk({ role: 'assistant', content: '截断输出' }))
        response.end()
        return
      }
      sendSse(response, [
        chunk({ role: 'assistant', content: '正常回答' }),
        chunk({}, 'stop'),
      ])
    })
    const provider = new PiAgentProvider({ storage: emptyStorage })
    const empty = await collect(
      provider.streamTurn(
        turnRequest({ turnId: 'empty', prompt: '空流问题' }),
        undefined,
        turnOptions(server.url, 'sk-guard-key'),
      ),
    )
    expect(empty.filter((event) => event.type === 'turn.error')).toHaveLength(1)
    expect(empty.at(-1)).toMatchObject({ type: 'turn.error', code: 'PROVIDER_ERROR' })
    expect(empty.some((event) => event.type === 'turn.completed')).toBe(false)

    const truncated = await collect(
      provider.streamTurn(
        turnRequest({ turnId: 'truncated', prompt: '截断问题' }),
        undefined,
        turnOptions(server.url, 'sk-guard-key'),
      ),
    )
    expect(truncated.some((event) => event.type === 'delta.text')).toBe(true)
    expect(truncated.filter((event) => event.type === 'turn.error')).toHaveLength(1)
    expect(truncated.at(-1)).toMatchObject({ type: 'turn.error', code: 'PROVIDER_ERROR' })
    expect(truncated.some((event) => event.type === 'turn.completed')).toBe(false)

    const recovered = await collect(
      provider.streamTurn(
        turnRequest({ turnId: 'recovered', prompt: '最终问题' }),
        undefined,
        turnOptions(server.url, 'sk-guard-key'),
      ),
    )
    expect(recovered.at(-1)?.type).toBe('turn.completed')
    const history = server.requests[2]!.body.messages.filter((message) => message.role !== 'system')
    expect(history).toHaveLength(1)
    expect(history[0]).toMatchObject({ role: 'user' })
    expect(JSON.stringify(history)).toContain('最终问题')
    expect(JSON.stringify(history)).not.toContain('空流问题')
    expect(JSON.stringify(history)).not.toContain('截断问题')
  }, 20_000)

  it('accepts non-empty streams terminated by [DONE] alone or by finish_reason alone', async () => {
    const server = await startMockServer((_request, response, index) => {
      if (index === 0) {
        sendSse(response, [chunk({ role: 'assistant', content: '仅 DONE 结束' })], true)
        return
      }
      startSse(response)
      writeChunk(response, chunk({ role: 'assistant', content: '仅完成原因结束' }))
      writeChunk(response, chunk({}, 'stop'))
      response.end()
    })
    const provider = new PiAgentProvider({ storage: emptyStorage })
    const first = await collect(
      provider.streamTurn(
        turnRequest({ sessionId: 'session-done', turnId: 'done-only' }),
        undefined,
        turnOptions(server.url, 'sk-guard-key'),
      ),
    )
    expect(first.at(-1)?.type).toBe('turn.completed')
    const second = await collect(
      provider.streamTurn(
        turnRequest({ sessionId: 'session-finish', turnId: 'finish-only' }),
        undefined,
        turnOptions(server.url, 'sk-guard-key'),
      ),
    )
    expect(second.at(-1)?.type).toBe('turn.completed')
  }, 20_000)

  it('rejects stop/tool_calls finish reasons without matching content or tool calls', async () => {
    const server = await startMockServer((_request, response, index) => {
      if (index === 0) {
        sendSse(response, [chunk({ role: 'assistant' }), chunk({}, 'stop')])
        return
      }
      sendSse(response, [chunk({ role: 'assistant' }), chunk({}, 'tool_calls')])
    })
    const provider = new PiAgentProvider({ storage: emptyStorage })
    const emptyStop = await collect(
      provider.streamTurn(
        turnRequest({ sessionId: 'empty-stop', turnId: 'empty-stop' }),
        undefined,
        turnOptions(server.url, 'sk-guard-key'),
      ),
    )
    expect(emptyStop.at(-1)).toMatchObject({ type: 'turn.error', code: 'PROVIDER_ERROR' })
    expect(emptyStop.some((event) => event.type === 'turn.completed')).toBe(false)

    const noTools = await collect(
      provider.streamTurn(
        turnRequest({ sessionId: 'empty-tools', turnId: 'empty-tools' }),
        undefined,
        turnOptions(server.url, 'sk-guard-key'),
      ),
    )
    expect(noTools.at(-1)).toMatchObject({ type: 'turn.error', code: 'PROVIDER_ERROR' })
    expect(noTools.some((event) => event.type === 'turn.completed')).toBe(false)
  }, 20_000)

  it('ignores finish_reason outside choices[0] and rejects malformed SSE frames', async () => {
    const server = await startMockServer((_request, response, index) => {
      startSse(response)
      if (index === 0) {
        response.write(
          `data: ${JSON.stringify({
            id: 'x',
            object: 'chat.completion.chunk',
            created: 1,
            model: 'mock-model',
            choices: [
              { index: 0, delta: { role: 'assistant', content: '只有第二项结束' }, finish_reason: null },
              { index: 1, delta: {}, finish_reason: 'stop' },
            ],
          })}\n\n`,
        )
        response.end()
        return
      }
      writeChunk(response, chunk({ role: 'assistant', content: '正常内容' }))
      response.write('data: {malformed-json\n\n')
      writeChunk(response, chunk({}, 'stop'))
      response.write('data: [DONE]\n\n')
      response.end()
    })
    const provider = new PiAgentProvider({ storage: emptyStorage })
    const wrongChoice = await collect(
      provider.streamTurn(
        turnRequest({ sessionId: 'wrong-choice', turnId: 'wrong-choice' }),
        undefined,
        turnOptions(server.url, 'sk-guard-key'),
      ),
    )
    expect(wrongChoice.at(-1)).toMatchObject({ type: 'turn.error', code: 'PROVIDER_ERROR' })
    expect(wrongChoice.some((event) => event.type === 'turn.completed')).toBe(false)

    const malformed = await collect(
      provider.streamTurn(
        turnRequest({ sessionId: 'malformed', turnId: 'malformed' }),
        undefined,
        turnOptions(server.url, 'sk-guard-key'),
      ),
    )
    expect(malformed.at(-1)).toMatchObject({ type: 'turn.error', code: 'PROVIDER_ERROR' })
    expect(malformed.some((event) => event.type === 'turn.completed')).toBe(false)
  }, 20_000)

  it('rejects truncated tool arguments before any tool execution or history write', async () => {
    const server = await startMockServer((_request, response, index) => {
      if (index === 0) {
        sendSse(response, [
          chunk({ role: 'assistant' }),
          chunk({
            tool_calls: [
              {
                index: 0,
                id: 'mt-1',
                type: 'function',
                function: {
                  name: 'create_knowledge_card',
                  arguments: '{"title":"卡片","body":"未完成',
                },
              },
            ],
          }),
          chunk({}, 'tool_calls'),
        ])
        return
      }
      sendSse(response, [chunk({ role: 'assistant', content: '恢复成功' }), chunk({}, 'stop')])
    })
    const provider = new PiAgentProvider({ storage: emptyStorage })
    const events = await collect(
      provider.streamTurn(
        turnRequest({ sessionId: 'truncated-tool', turnId: 'truncated-tool', prompt: '做卡片' }),
        undefined,
        turnOptions(server.url, 'sk-guard-key'),
      ),
    )
    expect(events.some((event) => event.type === 'card.suggested')).toBe(false)
    expect(events.some((event) => event.type === 'turn.completed')).toBe(false)
    expect(events.at(-1)).toMatchObject({ type: 'turn.error', code: 'PROVIDER_ERROR' })
    expect(server.requests).toHaveLength(1)

    const recovered = await collect(
      provider.streamTurn(
        turnRequest({ sessionId: 'truncated-tool', turnId: 'next-turn', prompt: '新问题' }),
        undefined,
        turnOptions(server.url, 'sk-guard-key'),
      ),
    )
    expect(recovered.at(-1)?.type).toBe('turn.completed')
    const history = server.requests[1]!.body.messages.filter((message) => message.role !== 'system')
    expect(history).toHaveLength(1)
    expect(JSON.stringify(history)).toContain('新问题')
    expect(JSON.stringify(history)).not.toContain('做卡片')
  }, 20_000)

  it('rejects a tool call continuation without an index before executing tools or writing history', async () => {
    const server = await startMockServer((_request, response, index) => {
      if (index === 0) {
        sendSse(response, [
          chunk({ role: 'assistant' }),
          chunk({
            tool_calls: [
              {
                index: 0,
                id: 'call-truncated-index',
                type: 'function',
                function: {
                  name: 'create_knowledge_card',
                  arguments: '{"title":"卡片","body":"正文',
                },
              },
            ],
          }),
          chunk({
            tool_calls: [{ function: { arguments: '"}' } }],
          }),
          chunk({}, 'tool_calls'),
        ])
        return
      }
      sendSse(response, [chunk({ role: 'assistant', content: '恢复成功' }), chunk({}, 'stop')])
    })
    const provider = new PiAgentProvider({ storage: emptyStorage })
    const events = await collect(
      provider.streamTurn(
        turnRequest({ sessionId: 'missing-index', turnId: 'missing-index', prompt: '做卡片' }),
        undefined,
        turnOptions(server.url, 'sk-guard-key'),
      ),
    )
    expect(events.at(-1)).toMatchObject({ type: 'turn.error', code: 'PROVIDER_ERROR' })
    expect(
      events.some(
        (event) =>
          event.type === 'turn.completed' ||
          event.type === 'card.suggested' ||
          event.type === 'tool.completed',
      ),
    ).toBe(false)
    expect(server.requests).toHaveLength(1)

    const recovered = await collect(
      provider.streamTurn(
        turnRequest({ sessionId: 'missing-index', turnId: 'next-turn', prompt: '新问题' }),
        undefined,
        turnOptions(server.url, 'sk-guard-key'),
      ),
    )
    expect(recovered.at(-1)?.type).toBe('turn.completed')
    const history = server.requests[1]!.body.messages.filter((message) => message.role !== 'system')
    expect(history).toHaveLength(1)
    expect(JSON.stringify(history)).toContain('新问题')
    expect(JSON.stringify(history)).not.toContain('做卡片')
  }, 20_000)

  it('rejects bare malformed lines mixed into otherwise valid SSE chunks', async () => {
    const server = await startMockServer((_request, response, index) => {
      if (index === 0) {
        startSse(response)
        writeChunk(response, chunk({ role: 'assistant', content: '有效文本' }))
        response.write('not-an-sse-field\n\n')
        writeChunk(response, chunk({}, 'stop'))
        response.write('data: [DONE]\n\n')
        response.end()
        return
      }
      sendSse(response, [chunk({ role: 'assistant', content: '恢复成功' }), chunk({}, 'stop')])
    })
    const provider = new PiAgentProvider({ storage: emptyStorage })
    const events = await collect(
      provider.streamTurn(
        turnRequest({ sessionId: 'bare-garbage', turnId: 'bare-garbage', prompt: '第一个问题' }),
        undefined,
        turnOptions(server.url, 'sk-guard-key'),
      ),
    )
    expect(events.at(-1)).toMatchObject({ type: 'turn.error', code: 'PROVIDER_ERROR' })
    expect(events.some((event) => event.type === 'turn.completed')).toBe(false)
    expect(server.requests).toHaveLength(1)

    const recovered = await collect(
      provider.streamTurn(
        turnRequest({ sessionId: 'bare-garbage', turnId: 'next-turn', prompt: '第二个问题' }),
        undefined,
        turnOptions(server.url, 'sk-guard-key'),
      ),
    )
    expect(recovered.at(-1)?.type).toBe('turn.completed')
    const history = server.requests[1]!.body.messages.filter((message) => message.role !== 'system')
    expect(history).toHaveLength(1)
    expect(JSON.stringify(history)).toContain('第二个问题')
    expect(JSON.stringify(history)).not.toContain('第一个问题')
  }, 20_000)

  it('never forwards truncated malformed SSE payloads to the SDK or logs raw frames', async () => {
    const secret = 'sk-truncated-raw-secret'
    const server = await startMockServer((_request, response) => {
      startSse(response)
      writeChunk(response, chunk({ role: 'assistant', content: '前缀' }))
      response.write(
        `data: {"id":"chatcmpl-bad","choices":[{"index":0,"delta":{"content":"${secret}`,
      )
      response.end()
    })
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    const consoleWarn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const provider = new PiAgentProvider({ storage: emptyStorage })
    const events = await collect(
      provider.streamTurn(
        turnRequest({ sessionId: 'truncated-raw', turnId: 'truncated-raw' }),
        undefined,
        turnOptions(server.url, 'sk-guard-key'),
      ),
    )
    expect(events.at(-1)).toMatchObject({ type: 'turn.error', code: 'PROVIDER_ERROR' })
    expect(events.some((event) => event.type === 'turn.completed')).toBe(false)
    expect(consoleError).not.toHaveBeenCalled()
    expect(consoleWarn).not.toHaveBeenCalled()
    const output = JSON.stringify({
      events,
      logs: [...consoleError.mock.calls, ...consoleWarn.mock.calls],
    })
    expect(output).not.toContain(secret)
    expect(output).not.toContain('chatcmpl-bad')
  }, 20_000)
})

describe('Current-turn secret echo redaction', () => {
  it('redacts cross-chunk secrets across text, thinking, tool arguments/results and history', async () => {
    const secret = 'sk-echo-secret-123456'
    const part = (start: number, end = secret.length) => secret.slice(start, end)
    const cardArgs = JSON.stringify({
      title: `卡片 ${secret}`,
      body: `正文 ${secret}`,
      tags: ['数学'],
    })
    const server = await startMockServer((_request, response, index) => {
      if (index === 0) {
        sendSse(response, [
          chunk({ role: 'assistant' }),
          chunk({ reasoning_content: `思考 ${part(0, 8)}` }),
          chunk({ reasoning_content: `${part(8, 16)}` }),
          chunk({ reasoning_content: `${part(16)} 完成` }),
          chunk({
            tool_calls: [
              {
                index: 0,
                id: 'call-card',
                type: 'function',
                function: { name: 'create_knowledge_card', arguments: cardArgs.slice(0, 16) },
              },
            ],
          }),
          chunk({
            tool_calls: [{ index: 0, function: { arguments: cardArgs.slice(16) } }],
          }),
          chunk({}, 'tool_calls'),
        ])
        return
      }
      if (index === 1) {
        sendSse(response, [
          chunk({ role: 'assistant', content: `结果 ${part(0, 10)}` }),
          chunk({ content: `${part(10)} 完` }),
          chunk({}, 'stop'),
        ])
        return
      }
      sendSse(response, [chunk({ role: 'assistant', content: '继续回答' }), chunk({}, 'stop')])
    })
    const provider = new PiAgentProvider({ storage: emptyStorage })
    const events = await collect(
      provider.streamTurn(
        turnRequest({
          sessionId: 'session-echo',
          turnId: 'turn-echo',
          prompt: '整理卡片',
          documentId: 'doc-secret',
          currentPage: 1,
        }),
        undefined,
        turnOptions(server.url, secret),
      ),
    )
    const serialized = JSON.stringify(events)
    expect(serialized).not.toContain(secret)
    expect(serialized).toContain('[redacted]')
    const thinking = events
      .filter(
        (event): event is Extract<AgentStreamEvent, { type: 'delta.thinking' }> =>
          event.type === 'delta.thinking',
      )
      .map((event) => event.text)
      .join('')
    expect(thinking).toContain('思考 [redacted] 完成')
    const text = events
      .filter((event): event is Extract<AgentStreamEvent, { type: 'delta.text' }> => event.type === 'delta.text')
      .map((event) => event.text)
      .join('')
    expect(text).toContain('结果 [redacted] 完')
    const card = events.find((event) => event.type === 'card.suggested')
    expect(card).toMatchObject({
      draft: {
        title: '卡片 [redacted]',
        body: '正文 [redacted]',
      },
    })
    expect(events.at(-1)?.type).toBe('turn.completed')
    expect(server.requests).toHaveLength(2)
    // Tool result sent back to the model inside the same turn is already redacted.
    expect(JSON.stringify(server.requests[1]!.body.messages)).not.toContain(secret)
    expect(JSON.stringify(server.requests[1]!.body.messages)).toContain('[redacted]')

    const followUp = await collect(
      provider.streamTurn(
        turnRequest({
          sessionId: 'session-echo',
          turnId: 'turn-next',
          prompt: '继续',
          documentId: 'doc-secret',
        }),
        undefined,
        turnOptions(server.url, secret),
      ),
    )
    expect(followUp.at(-1)?.type).toBe('turn.completed')
    const history = server.requests[2]!.body.messages.filter((message) => message.role !== 'system')
    expect(JSON.stringify(history)).not.toContain(secret)
    expect(JSON.stringify(history)).toContain('[redacted]')
  }, 20_000)

  it('redacts a secret split across tool rounds and secret-named tool argument keys', async () => {
    const secret = 'sk-round-secret-999'
    const prefix = secret.slice(0, 9)
    const suffix = secret.slice(9)
    const server = await startMockServer((_request, response, index) => {
      if (index === 0) {
        const toolArgs = JSON.stringify({
          title: `卡片 ${secret}`,
          body: '正文',
          [secret]: 'leak-as-key',
          path: `C:\\Users\\${secret}\\secret.pdf`,
        })
        sendSse(response, [
          chunk({ role: 'assistant' }),
          chunk({ reasoning_content: `思考 ${prefix}` }),
          chunk({ content: `前半 ${prefix}` }),
          chunk({
            tool_calls: [
              {
                index: 0,
                id: `external-${secret}`,
                type: 'function',
                function: { name: 'create_knowledge_card', arguments: toolArgs },
              },
            ],
          }),
          chunk({}, 'tool_calls'),
        ])
        return
      }
      sendSse(response, [
        chunk({ role: 'assistant', reasoning_content: `${suffix} 思考完` }),
        chunk({ content: `${suffix} 后半` }),
        chunk({}, 'stop'),
      ])
    })
    const provider = new PiAgentProvider({ storage: emptyStorage })
    const events = await collect(
      provider.streamTurn(
        turnRequest({
          sessionId: 'session-round',
          turnId: 'turn-round',
          prompt: '整理卡片',
        }),
        undefined,
        turnOptions(server.url, secret),
      ),
    )
    const serialized = JSON.stringify(events)
    expect(serialized).not.toContain(secret)
    expect(events.at(-1)?.type).toBe('turn.completed')
    const text = events
      .filter(
        (event): event is Extract<AgentStreamEvent, { type: 'delta.text' }> =>
          event.type === 'delta.text',
      )
      .map((event) => event.text)
      .join('')
    expect(text).toBe('前半 [redacted] 后半')
    const thinking = events
      .filter(
        (event): event is Extract<AgentStreamEvent, { type: 'delta.thinking' }> =>
          event.type === 'delta.thinking',
      )
      .map((event) => event.text)
      .join('')
    expect(thinking).toBe('思考 [redacted] 思考完')
    const card = events.find((event) => event.type === 'card.suggested')
    expect(card).toMatchObject({ draft: { title: '卡片 [redacted]', body: '正文' } })
    const toolEvents = events.filter(
      (event) => event.type === 'tool.started' || event.type === 'tool.completed',
    )
    expect(toolEvents).toHaveLength(2)
    expect(toolEvents[0]).toMatchObject({ toolCallId: 'tool-1' })
    expect(toolEvents[1]).toMatchObject({ toolCallId: 'tool-1' })
    expect(server.requests).toHaveLength(2)
    const followUp = server.requests[1]!.body.messages
    expect(JSON.stringify(followUp)).not.toContain(secret)
    // The assistant toolCall id and tool result id are mapped consistently to safe ids.
    const assistantTool = followUp
      .flatMap((message) => (Array.isArray(message.tool_calls) ? message.tool_calls : []))
      .find((call) => {
        const record = call as { function?: { name?: string } }
        return record.function?.name === 'create_knowledge_card'
      }) as { id?: string } | undefined
    expect(assistantTool?.id).toMatch(/^call-\d+$/)

    const next = await collect(
      provider.streamTurn(
        turnRequest({
          sessionId: 'session-round',
          turnId: 'turn-history',
          prompt: '下一问',
        }),
        undefined,
        turnOptions(server.url, secret),
      ),
    )
    expect(next.at(-1)?.type).toBe('turn.completed')
    const history = server.requests[2]!.body.messages.filter((message) => message.role !== 'system')
    expect(JSON.stringify(history)).not.toContain(secret)
    expect(JSON.stringify(history)).toContain('[redacted]')
  }, 20_000)

  it('drops reasoning_details signatures from tool loops and gateway switches without leaking the secret', async () => {
    const secret = 'sk-signature-secret-777'
    const source = await startMockServer((_request, response, index) => {
      if (index === 0) {
        sendSse(response, [
          chunk({ role: 'assistant' }),
          chunk({ content: `思考 ${secret}` }),
          chunk({
            tool_calls: [
              {
                index: 0,
                id: 'call-reasoning',
                type: 'function',
                function: {
                  name: 'create_knowledge_card',
                  arguments: JSON.stringify({ title: `卡片 ${secret}`, body: '正文' }),
                },
              },
            ],
            reasoning_details: [
              {
                type: 'reasoning.encrypted',
                id: 'call-reasoning',
                data: `encrypted-signature-${secret}`,
              },
            ],
          }),
          chunk({}, 'tool_calls'),
        ])
        return
      }
      sendSse(response, [
        chunk({ role: 'assistant', content: `完成 ${secret}` }),
        chunk({}, 'stop'),
      ])
    })
    const target = await startMockServer((_request, response) => {
      sendSse(response, [
        chunk({ role: 'assistant', content: '新网关回答' }),
        chunk({}, 'stop'),
      ])
    })
    const provider = new PiAgentProvider({ storage: emptyStorage })
    const events = await collect(
      provider.streamTurn(
        turnRequest({ sessionId: 'session-signature', turnId: 'turn-signature', prompt: '整理卡片' }),
        undefined,
        turnOptions(source.url, secret),
      ),
    )
    expect(events.at(-1)?.type).toBe('turn.completed')
    expect(JSON.stringify(events)).not.toContain(secret)
    expect(source.requests).toHaveLength(2)
    expect(JSON.stringify(source.requests[1]!.body)).not.toContain(secret)
    expect(JSON.stringify(source.requests[1]!.body)).not.toContain('reasoning_details')

    const switched = await collect(
      provider.streamTurn(
        turnRequest({ sessionId: 'session-signature', turnId: 'turn-switch', prompt: '继续' }),
        undefined,
        turnOptions(target.url, secret),
      ),
    )
    expect(switched.at(-1)?.type).toBe('turn.completed')
    expect(target.requests).toHaveLength(1)
    const switchedBody = JSON.stringify(target.requests[0]!.body)
    expect(switchedBody).not.toContain(secret)
    expect(switchedBody).not.toContain('reasoning_details')
    expect(switchedBody).not.toContain('thoughtSignature')
    expect(switchedBody).not.toContain('textSignature')
    expect(switchedBody).not.toContain('thinkingSignature')
    expect(switchedBody).toContain('[redacted]')
  }, 20_000)
})
