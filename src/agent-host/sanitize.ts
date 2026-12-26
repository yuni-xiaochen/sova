import type { Message } from '@mariozechner/pi-ai'
import type { AgentStreamEvent } from '../shared/agent.ts'
import { redactSecretText, redactSecretValue } from './redaction.ts'
import { isAgentToolName } from './roles.ts'
import { sanitizeToolArguments } from './tools.ts'

type CustomStreamEvent = Extract<
  AgentStreamEvent,
  { type: 'citation.added' | 'card.suggested' }
>

/**
 * Redacts content fields of custom stream events while preserving protocol
 * discriminants and identifiers (`type`, `turnId`, `documentId`, `page`, ...).
 */
export function sanitizeCustomEvent<T extends CustomStreamEvent>(
  event: T,
  secret?: string,
): T {
  if (!secret) return event
  const redact = (text: string) => redactSecretText(text, secret)
  if (event.type === 'citation.added') {
    const anchor = event.citation.anchor
    return {
      ...event,
      citation: {
        label: redact(event.citation.label),
        anchor: {
          ...anchor,
          exactQuote: redact(anchor.exactQuote),
          ...(anchor.prefix !== undefined ? { prefix: redact(anchor.prefix) } : {}),
          ...(anchor.suffix !== undefined ? { suffix: redact(anchor.suffix) } : {}),
        },
      },
    } as T
  }
  const draft = event.draft
  const source = draft.source
  const redactedExactQuote =
    source?.exactQuote !== undefined ? redact(source.exactQuote) : undefined
  const redactedQuote = source?.quote !== undefined ? redact(source.quote) : undefined
  const quoteChanged = Boolean(
    source &&
      ((source.exactQuote !== undefined && redactedExactQuote !== source.exactQuote) ||
        (source.quote !== undefined && redactedQuote !== source.quote)),
  )
  const sourceGeometry =
    source && !quoteChanged
      ? {
          ...(source.prefix !== undefined ? { prefix: redact(source.prefix) } : {}),
          ...(source.suffix !== undefined ? { suffix: redact(source.suffix) } : {}),
          ...(source.startOffset !== undefined ? { startOffset: source.startOffset } : {}),
          ...(source.endOffset !== undefined ? { endOffset: source.endOffset } : {}),
          ...(source.rects !== undefined ? { rects: source.rects } : {}),
          ...(source.highlightId !== undefined ? { highlightId: source.highlightId } : {}),
        }
      : {}
  return {
    ...event,
    draft: {
      ...draft,
      title: redact(draft.title),
      body: redact(draft.body),
      tags: draft.tags.map(redact),
      ...(source
        ? {
            source: {
              documentId: source.documentId,
              documentTitle: redact(source.documentTitle),
              page: source.page,
              ...(redactedExactQuote !== undefined ? { exactQuote: redactedExactQuote } : {}),
              ...(redactedQuote !== undefined ? { quote: redactedQuote } : {}),
              ...sourceGeometry,
            },
          }
        : {}),
    },
  } as T
}

/**
 * Sanitizes conversation history without touching protocol fields (`role`, `type`,
 * `api`, `provider`, `model`, `stopReason`, ...). Tool arguments are rebuilt from
 * their schema whitelist and tool call IDs/names are normalized to safe values.
 */
export function sanitizeHistoryMessages(messages: Message[], secret?: string): Message[] {
  if (!secret) return messages
  const redact = (text: string) => redactSecretText(text, secret)
  const toolIds = new Map<string, string>()
  let nextToolId = 1
  const safeToolId = (externalId: string) => {
    let mapped = toolIds.get(externalId)
    if (!mapped) {
      mapped = `call-${nextToolId++}`
      toolIds.set(externalId, mapped)
    }
    return mapped
  }
  return messages.map((message) => {
    if (message.role === 'user') {
      const content =
        typeof message.content === 'string'
          ? redact(message.content)
          : Array.isArray(message.content)
            ? message.content.map((item) =>
                item.type === 'text' ? { ...item, text: redact(item.text) } : item,
              )
            : message.content
      return { ...message, content }
    }
    if (message.role === 'assistant') {
      const content = message.content.map((item) => {
        if (item.type === 'text') return { ...item, text: redact(item.text) }
        if (item.type === 'thinking') return { ...item, thinking: redact(item.thinking) }
        if (item.type === 'toolCall') {
          const name = isAgentToolName(item.name) ? item.name : 'unknown_tool'
          return {
            ...item,
            id: safeToolId(item.id),
            name,
            arguments: sanitizeToolArguments(name, item.arguments, redact),
          }
        }
        return item
      })
      return {
        ...message,
        content,
        ...(message.errorMessage !== undefined
          ? { errorMessage: redact(message.errorMessage) }
          : {}),
      }
    }
    const toolName = isAgentToolName(message.toolName) ? message.toolName : 'unknown_tool'
    return {
      ...message,
      toolCallId: safeToolId(message.toolCallId),
      toolName,
      content: message.content.map((item) =>
        item.type === 'text' ? { ...item, text: redact(item.text) } : item,
      ),
      ...(message.details !== undefined
        ? { details: redactSecretValue(message.details, secret) }
        : {}),
    }
  })
}
