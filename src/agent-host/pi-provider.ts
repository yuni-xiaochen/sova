import { Agent, type AgentEvent, type AgentTool } from '@mariozechner/pi-agent-core'
import type { AssistantMessage, Message } from '@mariozechner/pi-ai'
import type { AgentProvider, AgentStreamEvent, AgentTurnRequest } from '../shared/agent.ts'
import { resolveAuthorizedDocumentId } from '../shared/agent.ts'
import type { ModelProviderConfig, ModelProviderPresetId } from '../shared/ipc.ts'
import {
  createEventMapper,
  type AgentEventMapper,
  type MapperSdkEvent,
} from './event-mapper.ts'
import { createVerifiedStreamFn } from './openai-stream.ts'
import { ProviderConfigurationError, createPiModel, resolveProviderRoute, sanitizeErrorMessage } from './providers.ts'
import {
  createStreamSecretRedactor,
  redactSecretText,
  type StreamSecretRedactor,
} from './redaction.ts'
import { getAgentRole, isAgentToolName } from './roles.ts'
import { sanitizeCustomEvent, sanitizeHistoryMessages } from './sanitize.ts'
import {
  createRoleTools,
  sanitizeToolArguments,
  type AgentToolPdfOptions,
  type AgentToolStorage,
} from './tools.ts'

export interface PiTurnOptions {
  providerId: Exclude<ModelProviderPresetId, 'fake-agent'>
  config: Pick<ModelProviderConfig, 'label' | 'baseUrl' | 'model'>
  /** Decrypted atomically with the route snapshot right before this turn starts. */
  apiKey?: string
}

export interface PiAgentProviderDependencies {
  storage: AgentToolStorage
  pdf?: AgentToolPdfOptions
  maxHistoryTurns?: number
  maxSessions?: number
  now?: () => string
}

interface SessionMemory {
  messages: Message[]
  documentId?: string
}

const MAX_PROMPT_CONTEXT_CHARS = 2000

class AsyncEventQueue<T> implements AsyncIterable<T> {
  private items: T[] = []
  private waiters: Array<(result: IteratorResult<T>) => void> = []
  private closed = false

  push(item: T) {
    if (this.closed) return
    const waiter = this.waiters.shift()
    if (waiter) waiter({ value: item, done: false })
    else this.items.push(item)
  }

  close() {
    if (this.closed) return
    this.closed = true
    while (this.waiters.length > 0) {
      this.waiters.shift()!({ value: undefined as T, done: true })
    }
  }

  [Symbol.asyncIterator](): AsyncIterator<T> {
    return {
      next: () => {
        if (this.items.length > 0) {
          return Promise.resolve({ value: this.items.shift()!, done: false })
        }
        if (this.closed) {
          return Promise.resolve({ value: undefined as T, done: true })
        }
        return new Promise((resolvePromise) => {
          this.waiters.push(resolvePromise)
        })
      },
      return: () => {
        this.close()
        return Promise.resolve({ value: undefined as T, done: true })
      },
    }
  }
}

function trimHistory(messages: Message[], maxTurns: number): Message[] {
  let turns = 0
  let boundary = 0
  for (let index = messages.length - 1; index >= 0; index--) {
    if (messages[index]!.role !== 'user') continue
    turns++
    if (turns === maxTurns) boundary = index
    if (turns > maxTurns) return messages.slice(boundary)
  }
  return messages
}

function cloneMessages(messages: Message[]): Message[] {
  return structuredClone(messages)
}

const ACTION_LABELS: Record<string, string> = {
  explain: '大白话解释',
  'derive-formula': '推导公式',
  example: '举例子',
  'save-card': '提炼为知识卡片',
  'add-vocab': '加入生词本',
}

export function buildUserPrompt(request: AgentTurnRequest): string {
  const sections: string[] = [request.prompt.trim()]
  if (request.action) {
    sections.push(`用户操作意图：${ACTION_LABELS[request.action] ?? request.action}`)
  }
  const quote = request.selection?.exactQuote?.trim()
  if (quote) {
    sections.push(
      `选中原文（第 ${request.selection!.page} 页）：\n"""\n${quote.slice(0, MAX_PROMPT_CONTEXT_CHARS)}\n"""`,
    )
  }
  const surrounding = request.surroundingContext?.trim()
  if (surrounding) {
    sections.push(`相邻上下文：\n${surrounding.slice(0, MAX_PROMPT_CONTEXT_CHARS)}`)
  }
  const documentId = resolveAuthorizedDocumentId(request)
  if (documentId) {
    const page = request.selection?.page ?? request.currentPage
    sections.push(
      `当前授权文档 ID：${documentId}${page ? `，当前阅读页：第 ${page} 页` : ''}。需要核对原文时请调用 read_document_context 工具。`,
    )
  }
  return sections.join('\n\n')
}

function mapAgentEvent(
  event: AgentEvent,
  redactors: {
    text: StreamSecretRedactor
    thinking: StreamSecretRedactor
    tool: StreamSecretRedactor
  },
  secret: string,
): MapperSdkEvent {
  if (event.type === 'message_update') {
    const inner = event.assistantMessageEvent
    if (inner.type === 'text_delta') {
      const delta = redactors.text.push(inner.delta)
      return delta
        ? { type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta } }
        : { type: 'message_update' }
    }
    if (inner.type === 'thinking_delta') {
      const delta = redactors.thinking.push(inner.delta)
      return delta
        ? { type: 'message_update', assistantMessageEvent: { type: 'thinking_delta', delta } }
        : { type: 'message_update' }
    }
    if (inner.type === 'text_end' || inner.type === 'thinking_end') {
      // Keep the cross-chunk secret buffer alive across tool rounds within this turn.
      return { type: 'message_update' }
    }
    if (inner.type === 'toolcall_delta') {
      redactors.tool.push(inner.delta)
      return { type: 'message_update' }
    }
    if (inner.type === 'toolcall_end') {
      redactors.tool.flush()
      return { type: 'message_update' }
    }
    return { type: 'message_update' }
  }
  if (event.type === 'tool_execution_start') {
    const toolName = isAgentToolName(event.toolName) ? event.toolName : 'unknown_tool'
    return {
      ...event,
      toolName,
      args: sanitizeToolArguments(toolName, event.args, (text) => redactSecretText(text, secret)),
    }
  }
  if (event.type === 'tool_execution_end') {
    return {
      type: 'tool_execution_end',
      toolCallId: event.toolCallId,
      toolName: isAgentToolName(event.toolName) ? event.toolName : 'unknown_tool',
      isError: event.isError,
    }
  }
  return event as unknown as MapperSdkEvent
}

/**
 * Pi Agent SDK backed provider. Keeps bounded, in-memory conversation history per
 * sessionId; cancelled, failed or transport-truncated turns never pollute that history.
 */
export class PiAgentProvider implements AgentProvider {
  readonly id = 'pi-agent'
  private readonly sessions = new Map<string, SessionMemory>()
  private readonly sessionDocuments = new Map<string, string | null>()
  private readonly activeControllers = new Set<AbortController>()
  private readonly maxHistoryTurns: number
  private readonly maxSessions: number
  private readonly now?: () => string
  private disposed = false
  private readonly streamFn = createVerifiedStreamFn()

  constructor(private readonly deps: PiAgentProviderDependencies) {
    this.maxHistoryTurns = Math.max(1, deps.maxHistoryTurns ?? 10)
    this.maxSessions = Math.max(1, deps.maxSessions ?? 64)
    this.now = deps.now
  }

  clearSession(sessionId: string) {
    this.sessions.delete(sessionId)
    this.sessionDocuments.delete(sessionId)
  }

  clearDocumentSessions(documentIds: string[]) {
    const ids = new Set(documentIds)
    for (const [sessionId, documentId] of [...this.sessionDocuments]) {
      if (ids.has(sessionId) || (documentId !== null && ids.has(documentId))) {
        this.sessionDocuments.delete(sessionId)
        this.sessions.delete(sessionId)
      }
    }
    for (const [sessionId, memory] of [...this.sessions]) {
      if (ids.has(sessionId) || (memory.documentId !== undefined && ids.has(memory.documentId))) {
        this.sessions.delete(sessionId)
        this.sessionDocuments.delete(sessionId)
      }
    }
  }

  clearAll() {
    this.sessions.clear()
    this.sessionDocuments.clear()
  }

  dispose() {
    if (this.disposed) return
    this.disposed = true
    for (const controller of this.activeControllers) controller.abort()
    this.activeControllers.clear()
    this.sessions.clear()
    this.sessionDocuments.clear()
  }

  private readHistory(sessionId: string): Message[] {
    const memory = this.sessions.get(sessionId)
    return memory ? cloneMessages(memory.messages) : []
  }

  private bindSessionDocument(sessionId: string, documentId: string | null) {
    if (this.sessionDocuments.has(sessionId)) return
    this.sessionDocuments.set(sessionId, documentId)
    while (this.sessionDocuments.size > this.maxSessions) {
      const oldest = this.sessionDocuments.keys().next().value
      if (oldest === undefined) break
      this.sessionDocuments.delete(oldest)
    }
  }

  private rememberDocument(sessionId: string, documentId: string | undefined) {
    if (!documentId) return
    const existing = this.sessions.get(sessionId)
    if (existing) existing.documentId = documentId
  }

  private appendHistory(sessionId: string, documentId: string | undefined, messages: Message[]) {
    const existing = this.sessions.get(sessionId)
    const combined = [...(existing?.messages ?? []), ...messages]
    const trimmed = trimHistory(combined, this.maxHistoryTurns)
    this.sessions.delete(sessionId)
    this.sessions.set(sessionId, {
      messages: cloneMessages(trimmed),
      documentId: documentId ?? existing?.documentId,
    })
    while (this.sessions.size > this.maxSessions) {
      const oldest = this.sessions.keys().next().value
      if (oldest === undefined) break
      this.sessions.delete(oldest)
    }
  }

  async *streamTurn(
    request: AgentTurnRequest,
    outerSignal?: AbortSignal,
    options?: PiTurnOptions,
  ): AsyncIterable<AgentStreamEvent> {
    const queue = new AsyncEventQueue<AgentStreamEvent>()
    const controller = new AbortController()
    this.activeControllers.add(controller)
    let finished = false
    let agentAbort: (() => void) | undefined
    let secret: string | undefined
    let failed = false
    const mapper: AgentEventMapper = createEventMapper({
      turnId: request.turnId,
      role: request.role,
      now: this.now,
      sanitizeError: (message) => sanitizeErrorMessage(message, secret),
      sanitizeText: (text) => redactSecretText(text, secret),
    })
    const push = (events: AgentStreamEvent[]) => {
      for (const event of events) queue.push(event)
    }
    const emit = (
      event: Extract<AgentStreamEvent, { type: 'citation.added' | 'card.suggested' }>,
    ) => push(mapper.emit(sanitizeCustomEvent(event, secret)))
    const forwardAbort = () => controller.abort(outerSignal?.reason)
    if (outerSignal?.aborted) forwardAbort()
    else outerSignal?.addEventListener('abort', forwardAbort, { once: true })

    const run = (async () => {
      let flushRedactors = () => {}
      try {
        push(mapper.open())
        if (this.disposed) throw new ProviderConfigurationError('模型服务已关闭')
        if (controller.signal.aborted) {
          failed = true
          push(mapper.cancel())
          return
        }
        const documentId = resolveAuthorizedDocumentId(request) ?? null
        const boundDocument = this.sessionDocuments.get(request.sessionId)
        if (boundDocument !== undefined && boundDocument !== documentId) {
          failed = true
          push(mapper.fail('CONFLICT', '会话已绑定到其他文档，请先清空会话后重试。'))
          return
        }
        this.bindSessionDocument(request.sessionId, documentId)
        if (!options) throw new ProviderConfigurationError('模型服务配置缺失')
        const route = resolveProviderRoute(options.providerId, options.config)
        const model = createPiModel(route)
        const apiKey = options.apiKey?.trim()
        secret = apiKey
        if (!apiKey) throw new ProviderConfigurationError('尚未配置 API Key，请在模型设置中填写。')
        if (controller.signal.aborted) {
          failed = true
          push(mapper.cancel())
          return
        }

        this.rememberDocument(request.sessionId, documentId ?? undefined)
        const history = this.readHistory(request.sessionId)
        const redactText = (text: string) => redactSecretText(text, apiKey)
        const tools: AgentTool<any, any>[] = createRoleTools({
          request,
          storage: this.deps.storage,
          emit,
          signal: controller.signal,
          pdf: this.deps.pdf,
          redactText,
        })
        const redactors = {
          text: createStreamSecretRedactor(apiKey),
          thinking: createStreamSecretRedactor(apiKey),
          tool: createStreamSecretRedactor(apiKey),
        }
        const agent = new Agent({
          initialState: {
            systemPrompt: getAgentRole(request.role).systemPrompt,
            model,
            tools,
            messages: cloneMessages(history),
            thinkingLevel: 'off',
          },
          getApiKey: () => apiKey,
          streamFn: this.streamFn,
          transformContext: async (messages) => sanitizeHistoryMessages(messages, apiKey),
          sessionId: request.sessionId,
        })
        const onAbort = () => agent.abort()
        agentAbort = onAbort
        if (controller.signal.aborted) agent.abort()
        else controller.signal.addEventListener('abort', onAbort, { once: true })
        flushRedactors = () => {
          const textRest = redactors.text.flush()
          if (textRest) {
            push(
              mapper.push({
                type: 'message_update',
                assistantMessageEvent: { type: 'text_delta', delta: textRest },
              }),
            )
          }
          const thinkingRest = redactors.thinking.flush()
          if (thinkingRest) {
            push(
              mapper.push({
                type: 'message_update',
                assistantMessageEvent: { type: 'thinking_delta', delta: thinkingRest },
              }),
            )
          }
          redactors.tool.flush()
        }
        const unsubscribe = agent.subscribe((event: AgentEvent) => {
          if (
            event.type === 'agent_end' ||
            (event.type === 'turn_end' &&
              event.message.role === 'assistant' &&
              (event.message.stopReason === 'error' || event.message.stopReason === 'aborted'))
          ) {
            flushRedactors()
          }
          push(mapper.push(mapAgentEvent(event, redactors, apiKey)))
        })
        try {
          await agent.prompt(buildUserPrompt(request))
          await agent.waitForIdle()
        } catch (error) {
          failed = true
          flushRedactors()
          push(mapper.fail('PROVIDER_ERROR', sanitizeErrorMessage(error, apiKey)))
        } finally {
          unsubscribe()
          controller.signal.removeEventListener('abort', onAbort)
          agentAbort = undefined
        }
        if (!mapper.isTerminal) flushRedactors()

        const newMessages = agent.state.messages.slice(history.length)
        const errored = newMessages.some(
          (message) =>
            message.role === 'assistant' &&
            (message.stopReason === 'error' || message.stopReason === 'aborted'),
        )
        if (controller.signal.aborted) {
          failed = true
          push(mapper.cancel())
        } else if (errored) {
          failed = true
          if (!mapper.isTerminal) {
            const failedMessage = newMessages.find(
              (message): message is AssistantMessage =>
                message.role === 'assistant' && Boolean(message.errorMessage),
            )
            push(
              mapper.fail(
                'PROVIDER_ERROR',
                sanitizeErrorMessage(failedMessage?.errorMessage ?? '模型服务返回错误', apiKey),
              ),
            )
          }
        } else if (!mapper.isTerminal) {
          push(mapper.complete())
        }
        if (!failed && mapper.outcome === 'completed') {
          this.appendHistory(
            request.sessionId,
            documentId ?? undefined,
            sanitizeHistoryMessages(newMessages, apiKey),
          )
        }
      } catch (error) {
        failed = true
        flushRedactors()
        push(mapper.fail('PROVIDER_ERROR', sanitizeErrorMessage(error, secret)))
      } finally {
        finished = true
        queue.close()
      }
    })()
    // Avoid unhandled rejection warnings if the consumer stops early.
    void run.catch(() => {})

    try {
      for await (const event of queue) {
        yield event
      }
    } finally {
      outerSignal?.removeEventListener('abort', forwardAbort)
      this.activeControllers.delete(controller)
      if (!finished) {
        controller.abort()
        agentAbort?.()
      }
    }
  }
}
