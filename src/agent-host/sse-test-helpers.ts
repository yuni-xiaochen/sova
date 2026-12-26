import { createServer, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { AgentStreamEvent, AgentTurnRequest } from '../shared/agent.ts'
import type { AgentToolStorage } from './tools.ts'

const servers: Array<() => Promise<void>> = []

export async function closeMockServers() {
  for (const close of servers.splice(0)) await close()
}

export interface CapturedRequest {
  body: {
    messages: Array<{ role: string; content?: unknown; tool_calls?: unknown[]; tool_call_id?: string }>
  }
}

export type Handler = (
  request: CapturedRequest,
  response: ServerResponse,
  index: number,
) => void | Promise<void>

export async function startMockServer(handler: Handler) {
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

export function chunk(
  delta: Record<string, unknown>,
  finishReason: string | null = null,
) {
  return {
    id: 'chatcmpl-guard',
    object: 'chat.completion.chunk',
    created: 1_700_000_000,
    model: 'mock-model',
    choices: [{ index: 0, delta, finish_reason: finishReason }],
  }
}

export function startSse(response: ServerResponse) {
  response.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
  })
}

export function writeChunk(response: ServerResponse, value: unknown) {
  response.write(`data: ${JSON.stringify(value)}\n\n`)
}

export function sendSse(response: ServerResponse, chunks: unknown[], done = true) {
  startSse(response)
  for (const item of chunks) writeChunk(response, item)
  if (done) {
    response.write('data: [DONE]\n\n')
    response.end()
  }
}

export const emptyStorage: AgentToolStorage = {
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

export const turnOptions = (baseUrl: string, apiKey?: string) => ({
  providerId: 'openai-compatible' as const,
  config: { label: 'Mock', baseUrl, model: 'mock-model' },
  ...(apiKey !== undefined ? { apiKey } : {}),
})

export function turnRequest(overrides: Partial<AgentTurnRequest> = {}): AgentTurnRequest {
  return {
    sessionId: 'session-guard',
    turnId: 'turn-1',
    role: 'tutor',
    prompt: '请回答',
    ...overrides,
  }
}

export async function collect(stream: AsyncIterable<AgentStreamEvent>) {
  const events: AgentStreamEvent[] = []
  for await (const event of stream) events.push(event)
  return events
}
