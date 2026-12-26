import type {
  AssistantMessage,
  ImageContent,
  Message,
  TextContent,
  ThinkingContent,
  ToolCall,
  ToolResultMessage,
} from '@mariozechner/pi-ai'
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
  const sanitizeText = (item: TextContent): TextContent => ({
    type: 'text',
    text: redact(item.text),
  })
  const sanitizeImage = (item: ImageContent): ImageContent => ({
    type: 'image',
    data: item.data,
    mimeType: item.mimeType,
  })
  return messages.map((message): Message => {
    if (message.role === 'user') {
      const content =
        typeof message.content === 'string'
          ? redact(message.content)
          : message.content.flatMap((item): (TextContent | ImageContent)[] => {
              if (item.type === 'text') return [sanitizeText(item)]
              if (item.type === 'image') return [sanitizeImage(item)]
              return []
            })
      return { role: 'user', content, timestamp: message.timestamp }
    }
    if (message.role === 'assistant') {
      const content: (TextContent | ThinkingContent | ToolCall)[] = []
      for (const item of message.content) {
        if (item.type === 'text') {
          content.push(sanitizeText(item))
        } else if (item.type === 'thinking') {
          content.push({
            type: 'thinking',
            thinking: redact(item.thinking),
            ...(item.redacted === true ? { redacted: true } : {}),
          })
        } else if (item.type === 'toolCall') {
          const name = isAgentToolName(item.name) ? item.name : 'unknown_tool'
          content.push({
            type: 'toolCall',
            id: safeToolId(item.id),
            name,
            arguments: sanitizeToolArguments(name, item.arguments, redact),
          })
        }
      }
      const diagnostics = message.diagnostics?.map((diagnostic) => ({
        type: diagnostic.type,
        timestamp: diagnostic.timestamp,
        ...(diagnostic.error
          ? {
              error: {
                ...(diagnostic.error.name !== undefined ? { name: diagnostic.error.name } : {}),
                message: redact(diagnostic.error.message),
                ...(diagnostic.error.stack !== undefined
                  ? { stack: redact(diagnostic.error.stack) }
                  : {}),
                ...(diagnostic.error.code !== undefined ? { code: diagnostic.error.code } : {}),
              },
            }
          : {}),
        ...(diagnostic.details !== undefined
          ? { details: redactSecretValue(diagnostic.details, secret) }
          : {}),
      }))
      const sanitized: AssistantMessage = {
        role: 'assistant',
        content,
        api: message.api,
        provider: message.provider,
        model: message.model,
        ...(message.responseModel !== undefined ? { responseModel: message.responseModel } : {}),
        ...(message.responseId !== undefined ? { responseId: message.responseId } : {}),
        ...(diagnostics !== undefined ? { diagnostics } : {}),
        usage: message.usage,
        stopReason: message.stopReason,
        ...(message.errorMessage !== undefined
          ? { errorMessage: redact(message.errorMessage) }
          : {}),
        timestamp: message.timestamp,
      }
      return sanitized
    }
    const toolName = isAgentToolName(message.toolName) ? message.toolName : 'unknown_tool'
    const content = message.content.flatMap((item): (TextContent | ImageContent)[] => {
      if (item.type === 'text') return [sanitizeText(item)]
      if (item.type === 'image') return [sanitizeImage(item)]
      return []
    })
    const sanitized: ToolResultMessage = {
      role: 'toolResult',
      toolCallId: safeToolId(message.toolCallId),
      toolName,
      content,
      ...(message.details !== undefined
        ? { details: redactSecretValue(message.details, secret) }
        : {}),
      isError: message.isError,
      timestamp: message.timestamp,
    }
    return sanitized
  })
}
