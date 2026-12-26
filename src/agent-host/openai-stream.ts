import type { StreamFn } from '@mariozechner/pi-agent-core'
import {
  createAssistantMessageEventStream,
  type AssistantMessage,
  type AssistantMessageEventStream,
  type Context,
  type Model,
  type SimpleStreamOptions,
} from '@mariozechner/pi-ai'
import { streamSimpleOpenAICompletions } from '@mariozechner/pi-ai/openai-completions'

export interface SseToolCallState {
  id: string
  name: string
  arguments: string
}

export interface SseVerificationState {
  sawDone: boolean
  sawFinishReason: boolean
  finishReason?: string
  sawContent: boolean
  malformed: boolean
  toolCalls: Map<number, SseToolCallState>
}

const ZERO_USAGE: AssistantMessage['usage'] = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
}

function inspectChunk(value: unknown, state: SseVerificationState): boolean {
  if (!value || typeof value !== 'object') return false
  const choices = (value as { choices?: unknown }).choices
  // Pi SDK consumes only choices[0]; termination/content signals elsewhere are ignored.
  if (!Array.isArray(choices) || choices.length === 0) return true
  const choice = choices[0]
  if (!choice || typeof choice !== 'object') return true
  const finish = (choice as { finish_reason?: unknown }).finish_reason
  if (typeof finish === 'string' && finish.length > 0) {
    state.sawFinishReason = true
    state.finishReason = finish
  }
  const delta = (choice as { delta?: unknown }).delta
  if (!delta || typeof delta !== 'object') return true
  const record = delta as Record<string, unknown>
  if (typeof record.content === 'string' && record.content.length > 0) {
    state.sawContent = true
  } else if (Array.isArray(record.content) && record.content.length > 0) {
    state.sawContent = true
  }
  for (const field of ['reasoning_content', 'reasoning', 'reasoning_text']) {
    if (typeof record[field] === 'string' && (record[field] as string).length > 0) {
      state.sawContent = true
    }
  }
  if (record.tool_calls !== undefined && record.tool_calls !== null) {
    if (!Array.isArray(record.tool_calls)) return false
    for (const raw of record.tool_calls) {
      if (!raw || typeof raw !== 'object') return false
      const tool = raw as { index?: unknown; id?: unknown; function?: unknown }
      if (
        typeof tool.index !== 'number' ||
        !Number.isSafeInteger(tool.index) ||
        tool.index < 0
      ) {
        // Every tool call delta must identify its slot; never guess index 0.
        return false
      }
      const index = tool.index
      let entry = state.toolCalls.get(index)
      if (!entry) {
        entry = { id: '', name: '', arguments: '' }
        state.toolCalls.set(index, entry)
      }
      if (typeof tool.id === 'string' && tool.id.length > 0 && !entry.id) entry.id = tool.id
      if (tool.function && typeof tool.function === 'object') {
        const fn = tool.function as { name?: unknown; arguments?: unknown }
        if (typeof fn.name === 'string' && fn.name.length > 0 && !entry.name) entry.name = fn.name
        if (typeof fn.arguments === 'string' && fn.arguments.length > 0) {
          entry.arguments += fn.arguments
        }
      }
    }
  }
  return true
}

function takeLine(buffer: string): { line: string; rest: string } | undefined {
  for (let i = 0; i < buffer.length; i++) {
    const char = buffer[i]
    if (char === '\n') return { line: buffer.slice(0, i), rest: buffer.slice(i + 1) }
    if (char === '\r') {
      if (i + 1 >= buffer.length) return undefined
      return {
        line: buffer.slice(0, i),
        rest: buffer.slice(buffer[i + 1] === '\n' ? i + 2 : i + 1),
      }
    }
  }
  return undefined
}

function observeSseStream(
  body: ReadableStream<Uint8Array>,
  state: SseVerificationState,
): ReadableStream<Uint8Array> {
  const reader = body.getReader()
  const decoder = new TextDecoder()
  const encoder = new TextEncoder()
  let lineBuffer = ''
  let rawEvent = ''
  let dataLines: string[] = []
  let failed = false
  let done = false

  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (failed || done) return
      let enqueued = false

      const fail = () => {
        if (failed) return
        failed = true
        state.malformed = true
        controller.error(new Error('Malformed SSE payload'))
        void reader.cancel().catch(() => {})
      }

      const processLine = (line: string): void => {
        if (line === '') {
          // Event boundary: validate before anything is handed to the OpenAI SDK.
          if (rawEvent.length === 0 && dataLines.length === 0) return
          if (dataLines.length > 0) {
            const payload = dataLines.join('\n').trim()
            if (payload) {
              if (payload === '[DONE]') {
                state.sawDone = true
              } else {
                let parsed: unknown
                try {
                  parsed = JSON.parse(payload)
                } catch {
                  fail()
                  return
                }
                if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
                  fail()
                  return
                }
                if (!inspectChunk(parsed, state)) {
                  fail()
                  return
                }
              }
            }
          }
          const bytes = encoder.encode(rawEvent + '\n')
          rawEvent = ''
          dataLines = []
          if (bytes.length > 0) {
            controller.enqueue(bytes)
            enqueued = true
          }
          return
        }
        if (line.startsWith(':')) {
          rawEvent += line + '\n'
          return
        }
        const colon = line.indexOf(':')
        const field = colon === -1 ? line : line.slice(0, colon)
        let value = colon === -1 ? '' : line.slice(colon + 1)
        if (value.startsWith(' ')) value = value.slice(1)
        if (field !== 'data' && field !== 'event' && field !== 'id' && field !== 'retry') {
          fail()
          return
        }
        rawEvent += line + '\n'
        if (field === 'data') dataLines.push(value)
      }

      const processBufferedLines = () => {
        while (!failed && !enqueued) {
          const next = takeLine(lineBuffer)
          if (!next) break
          lineBuffer = next.rest
          processLine(next.line)
        }
      }

      while (!enqueued && !failed && !done) {
        processBufferedLines()
        if (enqueued || failed) return
        let chunk: ReadableStreamReadResult<Uint8Array>
        try {
          chunk = await reader.read()
        } catch (error) {
          if (failed) return
          failed = true
          controller.error(error instanceof Error ? error : new Error(String(error)))
          return
        }
        if (chunk.done) {
          done = true
          lineBuffer += decoder.decode()
          while (lineBuffer.length > 0 && !failed) {
            const next = takeLine(lineBuffer)
            if (next) {
              lineBuffer = next.rest
              processLine(next.line)
            } else if (lineBuffer.endsWith('\r')) {
              const line = lineBuffer.slice(0, -1)
              lineBuffer = ''
              processLine(line)
            } else {
              const line = lineBuffer
              lineBuffer = ''
              processLine(line)
            }
          }
          if (!failed) {
            processLine('')
          }
          if (!failed) {
            controller.close()
          }
          return
        }
        lineBuffer += decoder.decode(chunk.value, { stream: true })
      }
    },
    cancel(reason) {
      done = true
      return reader.cancel(reason).catch(() => undefined)
    },
  })
}

export function describeSseFailure(
  state: SseVerificationState | undefined,
  aborted: boolean,
): string | undefined {
  if (aborted) return undefined
  if (!state) return '模型服务未返回可验证的流式响应'
  if (state.malformed) return '模型流式响应包含无法解析的数据帧'
  if (!state.sawFinishReason && !state.sawDone) {
    return '模型流式响应意外中断（缺少 finish_reason 或 [DONE]）'
  }
  const toolEntries = [...state.toolCalls.values()]
  if (
    (state.finishReason === 'tool_calls' || state.finishReason === 'function_call') &&
    toolEntries.length === 0
  ) {
    return '模型流式响应声明了工具调用但未返回任何工具调用'
  }
  for (const entry of toolEntries) {
    if (!entry.id || !entry.name) return '模型工具调用缺少有效标识或名称'
    let parsed: unknown
    try {
      parsed = JSON.parse(entry.arguments)
    } catch {
      return '模型工具调用参数不是合法完整 JSON'
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return '模型工具调用参数必须是 JSON 对象'
    }
  }
  if (!state.sawContent && toolEntries.length === 0) {
    return '模型流式响应为空，未返回有效内容'
  }
  return undefined
}

function wrapAssistantStream(
  source: AssistantMessageEventStream,
  getState: () => SseVerificationState | undefined,
  model: Model<any>,
  signal?: AbortSignal,
): AssistantMessageEventStream {
  const output = createAssistantMessageEventStream()
  const failureMessage = (aborted: boolean, message: string): AssistantMessage => ({
    role: 'assistant',
    content: [],
    api: model.api,
    provider: model.provider,
    model: model.id,
    usage: ZERO_USAGE,
    stopReason: aborted ? 'aborted' : 'error',
    errorMessage: message,
    timestamp: Date.now(),
  })
  void (async () => {
    try {
      for await (const event of source) {
        if (event.type === 'done') {
          const aborted = signal?.aborted === true
          const problem = describeSseFailure(getState(), aborted)
          if (problem) {
            output.push({
              type: 'error',
              reason: 'error',
              error: { ...event.message, stopReason: 'error', errorMessage: problem },
            })
            output.end()
            return
          }
          output.push(event)
          output.end()
          return
        }
        if (event.type === 'error') {
          output.push(event)
          output.end()
          return
        }
        output.push(event)
      }
      const aborted = signal?.aborted === true
      const problem =
        describeSseFailure(getState(), aborted) ??
        (aborted ? 'Request was aborted' : '模型流式响应未返回结果')
      output.push({
        type: 'error',
        reason: aborted ? 'aborted' : 'error',
        error: failureMessage(aborted, problem),
      })
      output.end()
    } catch (error) {
      const aborted = signal?.aborted === true
      output.push({
        type: 'error',
        reason: aborted ? 'aborted' : 'error',
        error: failureMessage(
          aborted,
          error instanceof Error ? error.message : String(error),
        ),
      })
      output.end()
    }
  })()
  return output
}

/**
 * Wraps pi-ai's OpenAI-completions stream so transport termination is verified against
 * the raw SSE body (finish_reason / [DONE] plus non-empty data). pi-ai 0.73.1 defaults
 * stopReason to `stop`, so an empty 200 SSE or a truncated EOF would otherwise look
 * like a successful completion and pollute session history.
 */
export function createVerifiedStreamFn(
  originalStreamSimple: typeof streamSimpleOpenAICompletions = streamSimpleOpenAICompletions,
): StreamFn {
  const verified = (
    model: Model<any>,
    context: Context,
    options?: SimpleStreamOptions,
  ): AssistantMessageEventStream => {
    let state: SseVerificationState | undefined
    const originalFetch = globalThis.fetch.bind(globalThis)
    const verifiedFetch: typeof fetch = async (input, init) => {
      const response = await originalFetch(input, init)
      const contentType = response.headers.get('content-type')?.toLowerCase() ?? ''
      if (response.ok && contentType.includes('text/event-stream') && response.body) {
        const current: SseVerificationState = {
          sawDone: false,
          sawFinishReason: false,
          sawContent: false,
          malformed: false,
          toolCalls: new Map(),
        }
        state = current
        return new Response(observeSseStream(response.body, current), {
          status: response.status,
          statusText: response.statusText,
          headers: response.headers,
        })
      }
      return response
    }
    const previousFetch = globalThis.fetch
    globalThis.fetch = verifiedFetch
    let source: AssistantMessageEventStream
    try {
      // streamSimpleOpenAICompletions constructs the OpenAI client synchronously before
      // its first await, so it captures our per-turn fetch observer while swapped in.
      source = originalStreamSimple(model as Model<'openai-completions'>, context, options)
    } finally {
      globalThis.fetch = previousFetch
    }
    return wrapAssistantStream(source, () => state, model, options?.signal)
  }
  return verified as unknown as StreamFn
}
