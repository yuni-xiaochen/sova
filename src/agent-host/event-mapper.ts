import type { AgentRoleId, AgentStreamEvent } from '../shared/agent.ts'
import { isAgentToolName } from './roles.ts'

export interface MapperAssistantMessageLike {
  role?: string
  stopReason?: string
  errorMessage?: string
}

/** Structural subset of pi-agent-core `AgentEvent` that the mapper understands. */
export type MapperSdkEvent =
  | { type: 'agent_start' }
  | { type: 'turn_start' }
  | { type: 'message_start'; message?: MapperAssistantMessageLike }
  | { type: 'message_update'; assistantMessageEvent?: { type?: string; delta?: string } }
  | { type: 'message_end'; message?: MapperAssistantMessageLike }
  | { type: 'tool_execution_start'; toolCallId: string; toolName: string; args?: unknown }
  | { type: 'tool_execution_update'; toolCallId: string; toolName: string; partialResult?: unknown }
  | {
      type: 'tool_execution_end'
      toolCallId: string
      toolName: string
      isError?: boolean
      result?: unknown
    }
  | { type: 'turn_end'; message?: MapperAssistantMessageLike }
  | { type: 'agent_end'; messages?: MapperAssistantMessageLike[] }

export type MapperCustomEvent = Extract<
  AgentStreamEvent,
  { type: 'citation.added' | 'card.suggested' | 'delta.text' | 'delta.thinking' | 'tool.started' | 'tool.completed' }
>

export type MapperOutcome = 'completed' | 'error' | 'cancelled'

export interface EventMapperOptions {
  turnId: string
  role: AgentRoleId
  now?: () => string
  sanitizeError?: (message: string) => string
  sanitizeText?: (text: string) => string
}

export interface AgentEventMapper {
  readonly isTerminal: boolean
  readonly outcome: MapperOutcome | undefined
  open(): AgentStreamEvent[]
  push(event: MapperSdkEvent): AgentStreamEvent[]
  emit(event: MapperCustomEvent): AgentStreamEvent[]
  complete(): AgentStreamEvent[]
  fail(code: string, message: string): AgentStreamEvent[]
  cancel(): AgentStreamEvent[]
}

function truncate(text: string, max: number) {
  return text.length > max ? text.slice(0, max) + '…' : text
}

export function summarizeToolCall(toolName: string, args: unknown): string | undefined {
  const record =
    args && typeof args === 'object' && !Array.isArray(args)
      ? (args as Record<string, unknown>)
      : {}
  switch (toolName) {
    case 'read_document_context': {
      const page = typeof record.page === 'number' ? record.page : undefined
      const radius = record.radius === 0 ? 0 : 1
      if (!page) return '读取当前文档上下文'
      return radius === 0 ? `读取第 ${page} 页` : `读取第 ${page} 页及相邻页`
    }
    case 'create_knowledge_card': {
      const title = typeof record.title === 'string' ? record.title.trim() : ''
      return title ? `生成卡片草稿：${truncate(title, 40)}` : '生成知识卡片草稿'
    }
    case 'search_cards': {
      const query = typeof record.query === 'string' ? record.query.trim() : ''
      return query ? `检索卡片：${truncate(query, 40)}` : '检索知识卡片'
    }
    default:
      return undefined
  }
}

/**
 * State machine that maps Pi Agent SDK stream events into `AgentStreamEvent`s.
 * Guarantees exactly one terminal event (`turn.completed` xor `turn.error`) and
 * drops every event that arrives after the terminal state.
 */
export function createEventMapper(options: EventMapperOptions): AgentEventMapper {
  const now = options.now ?? (() => new Date().toISOString())
  const sanitizeError = options.sanitizeError ?? ((message: string) => message)
  const sanitizeText = options.sanitizeText ?? ((text: string) => text)
  const toolSummaries = new Map<string, string | undefined>()
  const toolCallIds = new Map<string, string>()
  let nextToolCallId = 1
  const safeToolCallId = (externalId: string) => {
    let mapped = toolCallIds.get(externalId)
    if (!mapped) {
      mapped = `tool-${nextToolCallId++}`
      toolCallIds.set(externalId, mapped)
    }
    return mapped
  }
  let started = false
  let terminal: MapperOutcome | undefined

  function startEvents(): AgentStreamEvent[] {
    if (started) return []
    started = true
    return [
      {
        type: 'turn.started',
        turnId: options.turnId,
        role: options.role,
        startedAt: now(),
      },
    ]
  }

  function completeInto(output: AgentStreamEvent[]) {
    if (terminal) return output
    terminal = 'completed'
    output.push({ type: 'turn.completed', turnId: options.turnId, completedAt: now() })
    return output
  }

  function failInto(output: AgentStreamEvent[], code: string, message: string) {
    if (terminal) return output
    terminal = code === 'CANCELLED' ? 'cancelled' : 'error'
    const safe =
      code === 'CANCELLED'
        ? message
        : sanitizeError(message) || '模型服务请求失败，请检查网络与模型配置。'
    output.push({ type: 'turn.error', turnId: options.turnId, code, message: safe })
    return output
  }

  const mapper: AgentEventMapper = {
    get isTerminal() {
      return terminal !== undefined
    },
    get outcome() {
      return terminal
    },
    open() {
      if (terminal) return []
      return startEvents()
    },
    emit(event) {
      if (terminal) return []
      return [...startEvents(), event]
    },
    complete() {
      if (terminal) return []
      const output = startEvents()
      return completeInto(output)
    },
    fail(code, message) {
      if (terminal) return []
      const output = startEvents()
      return failInto(output, code, message)
    },
    cancel() {
      return mapper.fail('CANCELLED', 'Turn cancelled')
    },
    push(event) {
      if (terminal) return []
      const output = startEvents()
      switch (event.type) {
        case 'message_update': {
          const inner = event.assistantMessageEvent
          if (!inner) break
          if (inner.type === 'text_delta' && typeof inner.delta === 'string' && inner.delta) {
            output.push({
              type: 'delta.text',
              turnId: options.turnId,
              text: sanitizeText(inner.delta),
            })
          } else if (
            inner.type === 'thinking_delta' &&
            typeof inner.delta === 'string' &&
            inner.delta
          ) {
            output.push({
              type: 'delta.thinking',
              turnId: options.turnId,
              text: sanitizeText(inner.delta),
            })
          }
          break
        }
        case 'tool_execution_start': {
          const toolCallId = safeToolCallId(event.toolCallId)
          const toolName = isAgentToolName(event.toolName) ? event.toolName : 'unknown_tool'
          const rawSummary = summarizeToolCall(toolName, event.args)
          const summary = rawSummary === undefined ? undefined : sanitizeText(rawSummary)
          toolSummaries.set(toolCallId, summary)
          output.push({
            type: 'tool.started',
            turnId: options.turnId,
            toolCallId,
            toolName,
            ...(summary ? { summary } : {}),
          })
          break
        }
        case 'tool_execution_end': {
          const toolCallId = safeToolCallId(event.toolCallId)
          const toolName = isAgentToolName(event.toolName) ? event.toolName : 'unknown_tool'
          const summary =
            toolSummaries.get(toolCallId) ?? summarizeToolCall(toolName, undefined)
          toolSummaries.delete(toolCallId)
          output.push({
            type: 'tool.completed',
            turnId: options.turnId,
            toolCallId,
            toolName,
            ok: event.isError !== true,
            ...(summary ? { summary: sanitizeText(summary) } : {}),
          })
          break
        }
        case 'turn_end': {
          const stopReason = event.message?.stopReason
          if (stopReason === 'error') {
            return failInto(
              output,
              'PROVIDER_ERROR',
              event.message?.errorMessage || '模型服务返回错误',
            )
          }
          if (stopReason === 'aborted') return failInto(output, 'CANCELLED', 'Turn cancelled')
          break
        }
        case 'agent_end': {
          const messages = event.messages ?? []
          let lastAssistant: MapperAssistantMessageLike | undefined
          for (let index = messages.length - 1; index >= 0; index--) {
            if (messages[index]?.role === 'assistant') {
              lastAssistant = messages[index]
              break
            }
          }
          if (lastAssistant?.stopReason === 'error') {
            return failInto(
              output,
              'PROVIDER_ERROR',
              lastAssistant.errorMessage || '模型服务返回错误',
            )
          }
          if (lastAssistant?.stopReason === 'aborted') {
            return failInto(output, 'CANCELLED', 'Turn cancelled')
          }
          return completeInto(output)
        }
        default:
          break
      }
      return output
    },
  }
  return mapper
}
