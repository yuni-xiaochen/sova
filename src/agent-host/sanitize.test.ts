import type { AssistantMessage, ToolCall, ToolResultMessage, Usage } from '@mariozechner/pi-ai'
import { describe, expect, it } from 'vitest'
import { redactSecretValue } from './redaction.ts'
import { sanitizeCustomEvent, sanitizeHistoryMessages } from './sanitize.ts'
import { sanitizeToolArguments } from './tools.ts'

const secret = 'sk-sanitize-secret'
const usage: Usage = {
  input: 1,
  output: 1,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 2,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
}

function assistant(overrides: Partial<AssistantMessage>): AssistantMessage {
  return {
    role: 'assistant',
    content: [{ type: 'text', text: 'ok' }],
    api: 'openai-completions',
    provider: 'deepseek',
    model: 'deepseek-chat',
    usage,
    stopReason: 'stop',
    timestamp: 1,
    ...overrides,
  }
}

describe('sanitizeCustomEvent', () => {
  it('redacts content fields while preserving protocol discriminants and geometry', () => {
    const rects = [{ x: 0.1, y: 0.2, width: 0.3, height: 0.4 }]
    const card = sanitizeCustomEvent(
      {
        type: 'card.suggested',
        turnId: 'turn-1',
        draft: {
          title: `卡片 ${secret}`,
          body: `正文 ${secret}`,
          tags: [`数学 ${secret}`],
          source: {
            documentId: 'doc-1',
            documentTitle: `讲义 ${secret}`,
            page: 3,
            exactQuote: `原文 ${secret}`,
            quote: `原文 ${secret}`,
            prefix: `前 ${secret}`,
            suffix: `后 ${secret}`,
            startOffset: 0,
            endOffset: 2,
            rects,
          },
        },
      },
      secret,
    )
    expect(card.type).toBe('card.suggested')
    expect(card.turnId).toBe('turn-1')
    expect(card.draft.title).not.toContain(secret)
    expect(card.draft.body).not.toContain(secret)
    expect(card.draft.tags[0]).not.toContain(secret)
    expect(card.draft.source).toMatchObject({
      documentId: 'doc-1',
      page: 3,
    })
    expect(card.draft.source?.rects).toBeUndefined()
    expect(card.draft.source?.startOffset).toBeUndefined()
    expect(card.draft.source?.endOffset).toBeUndefined()
    expect(card.draft.source?.prefix).toBeUndefined()
    expect(
      JSON.stringify([
        card.draft.source?.documentTitle,
        card.draft.source?.exactQuote,
        card.draft.source?.quote,
      ]),
    ).not.toContain(secret)

    const preserved = sanitizeCustomEvent(
      {
        type: 'card.suggested',
        turnId: 'turn-2',
        draft: {
          title: `标题 ${secret}`,
          body: '正文',
          tags: [],
          source: {
            documentId: 'doc-1',
            documentTitle: `讲义 ${secret}`,
            page: 3,
            exactQuote: '未含密钥的引用',
            quote: '未含密钥的引用',
            prefix: `前 ${secret}`,
            suffix: '后',
            startOffset: 1,
            endOffset: 7,
            rects,
          },
        },
      },
      secret,
    )
    expect(preserved.draft.source).toMatchObject({
      documentId: 'doc-1',
      page: 3,
      exactQuote: '未含密钥的引用',
      quote: '未含密钥的引用',
      suffix: '后',
      startOffset: 1,
      endOffset: 7,
      rects,
    })
    expect(preserved.draft.source?.prefix).not.toContain(secret)

    const citation = sanitizeCustomEvent(
      {
        type: 'citation.added',
        turnId: 'turn-1',
        citation: {
          label: `P.3 ${secret}`,
          anchor: {
            documentId: 'doc-1',
            page: 3,
            exactQuote: `原文 ${secret}`,
            prefix: secret,
            suffix: secret,
          },
        },
      },
      secret,
    )
    expect(citation.type).toBe('citation.added')
    expect(citation.turnId).toBe('turn-1')
    expect(citation.citation.anchor.documentId).toBe('doc-1')
    expect(citation.citation.anchor.page).toBe(3)
    expect(JSON.stringify(citation.citation)).not.toContain(secret)
  })
})

describe('sanitizeToolArguments', () => {
  it('rebuilds only whitelisted fields and drops unknown keys (including secret property names)', () => {
    expect(
      sanitizeToolArguments(
        'create_knowledge_card',
        {
          title: `标题 ${secret}`,
          body: '正文',
          tags: [`标签 ${secret}`, 42, { [secret]: 'x' }],
          page: 2,
          [secret]: 'leak',
          path: 'C:\\Users\\secret\\file.pdf',
        },
        (text) => text.replaceAll(secret, '[redacted]'),
      ),
    ).toEqual({
      title: '标题 [redacted]',
      body: '正文',
      tags: ['标签 [redacted]'],
      page: 2,
    })
    expect(sanitizeToolArguments('read_document_context', { page: 3, radius: 1, path: '/etc/passwd', [secret]: true })).toEqual({ page: 3, radius: 1 })
    expect(sanitizeToolArguments('search_cards', { query: `q ${secret}`, limit: 5, extra: 'x' }, (t) => t.replaceAll(secret, '[redacted]'))).toEqual({ query: 'q [redacted]', limit: 5 })
    expect(sanitizeToolArguments('unknown_tool', { [secret]: 'leak', title: 'x' })).toEqual({})
    expect(sanitizeToolArguments('create_knowledge_card', { title: { [secret]: 'nested' } })).toEqual({})
  })
})

describe('sanitizeHistoryMessages', () => {
  it('preserves protocol fields, redacts content, whitelists tool args and normalizes ids/names', () => {
    const messages = [
      { role: 'user' as const, content: `请看 ${secret}`, timestamp: 1 },
      assistant({
        content: [
          { type: 'thinking', thinking: `思考 ${secret}` },
          { type: 'text', text: `回答 ${secret}` },
          {
            type: 'toolCall',
            id: `external-${secret}`,
            name: 'create_knowledge_card',
            arguments: {
              title: `卡片 ${secret}`,
              body: '内容',
              [secret]: 'leak-key',
              path: `C:\\Users\\${secret}\\file.pdf`,
            },
          },
          {
            type: 'toolCall',
            id: 'unknown-call',
            name: `unknown-${secret}`,
            arguments: { [secret]: 'leak-key', title: secret },
          },
        ],
        stopReason: 'toolUse',
        errorMessage: `错误 ${secret}`,
      }),
      {
        role: 'toolResult',
        toolCallId: `external-${secret}`,
        toolName: 'create_knowledge_card',
        content: [{ type: 'text', text: `工具结果 ${secret}` }],
        details: { [secret]: 'leak', note: `详情 ${secret}` },
        isError: false,
        timestamp: 1,
      } satisfies ToolResultMessage,
      assistant({ content: [{ type: 'text', text: '完成' }], timestamp: 2 }),
    ]
    const clean = sanitizeHistoryMessages(messages, secret)
    expect(clean.map((message) => message.role)).toEqual([
      'user',
      'assistant',
      'toolResult',
      'assistant',
    ])
    const first = clean[1] as AssistantMessage
    expect(first.api).toBe('openai-completions')
    expect(first.provider).toBe('deepseek')
    expect(first.model).toBe('deepseek-chat')
    expect(first.stopReason).toBe('toolUse')
    expect(first.content[0]).toMatchObject({ type: 'thinking' })
    expect(first.content[1]).toMatchObject({ type: 'text' })
    const tool = first.content[2] as { type: 'toolCall'; id: string; name: string; arguments: Record<string, unknown> }
    expect(tool.type).toBe('toolCall')
    expect(tool.name).toBe('create_knowledge_card')
    expect(tool.id).toMatch(/^call-\d+$/)
    expect(tool.arguments).toEqual({ title: '卡片 [redacted]', body: '内容' })
    const unknown = first.content[3] as { name: string; arguments: Record<string, unknown> }
    expect(unknown.name).toBe('unknown_tool')
    expect(unknown.arguments).toEqual({})
    const toolResult = clean[2] as ToolResultMessage
    expect(toolResult.toolCallId).toBe(tool.id)
    expect(toolResult.content[0]).toEqual({ type: 'text', text: '工具结果 [redacted]' })
    expect(toolResult.details).toEqual({ note: '详情 [redacted]' })
    // No secret survives in any content/message/argument/details field.
    const contentPayload = JSON.stringify([
      clean[0],
      first.content,
      first.errorMessage,
      toolResult.content,
      toolResult.details,
      toolResult.toolName,
      toolResult.toolCallId,
      clean[3],
    ])
    expect(contentPayload).not.toContain(secret)
    expect((clean[0] as { content: string }).content).toBe('请看 [redacted]')
    expect(first.errorMessage).toBe('错误 [redacted]')
  })

  it('rebuilds content blocks without provider signature fields that may carry secrets', () => {
    const messages: AssistantMessage[] = [
      assistant({
        content: [
          {
            type: 'thinking',
            thinking: `思考 ${secret}`,
            thinkingSignature: `encrypted-${secret}`,
            redacted: true,
          } as AssistantMessage['content'][number],
          {
            type: 'text',
            text: `回答 ${secret}`,
            textSignature: `signature-${secret}`,
          } as AssistantMessage['content'][number],
          {
            type: 'toolCall',
            id: 'call-signature',
            name: 'search_cards',
            arguments: { query: `查询 ${secret}`, limit: 3 },
            thoughtSignature: `reasoning-${secret}`,
          } as AssistantMessage['content'][number],
        ],
        diagnostics: [
          {
            type: 'provider_error',
            timestamp: 1,
            error: { name: 'Error', message: `诊断 ${secret}`, stack: `stack ${secret}` },
            details: { reason: `详情 ${secret}` },
          },
        ],
        stopReason: 'toolUse',
      }),
    ]
    const clean = sanitizeHistoryMessages(messages, secret) as AssistantMessage[]
    const content = clean[0]!.content
    expect(JSON.stringify(clean)).not.toContain(secret)
    expect(content).toHaveLength(3)
    expect(content[0]).toEqual({ type: 'thinking', thinking: '思考 [redacted]', redacted: true })
    expect(content[1]).toEqual({ type: 'text', text: '回答 [redacted]' })
    const toolCall = content[2] as ToolCall
    expect(toolCall).toEqual({
      type: 'toolCall',
      id: 'call-1',
      name: 'search_cards',
      arguments: { query: '查询 [redacted]', limit: 3 },
    })
    for (const key of ['thinkingSignature', 'textSignature', 'thoughtSignature']) {
      expect(JSON.stringify(clean)).not.toContain(key)
    }
    expect(clean[0]!.api).toBe('openai-completions')
    expect(clean[0]!.provider).toBe('deepseek')
    expect(clean[0]!.model).toBe('deepseek-chat')
    expect(clean[0]!.stopReason).toBe('toolUse')
  })
})

describe('redactSecretValue object keys', () => {
  it('drops keys containing the secret and redacts nested values', () => {
    const value = {
      [secret]: 'leak',
      keep: `value ${secret}`,
      nested: { [secret]: 'nested-leak', ok: 'fine', text: `text ${secret}` },
      list: [{ [secret]: 'deep' }, `item ${secret}`],
    }
    const clean = redactSecretValue(value, secret)
    expect(clean).toEqual({
      keep: 'value [redacted]',
      nested: { ok: 'fine', text: 'text [redacted]' },
      list: [{}, 'item [redacted]'],
    })
    expect(JSON.stringify(clean)).not.toContain(secret)
  })

  it('keeps protocol fields intact even when the secret is a single common character', () => {
    const single = 'e'
    const event = sanitizeCustomEvent(
      {
        type: 'card.suggested',
        turnId: 'turn-1',
        draft: {
          title: 'hello',
          body: 'secret text',
          tags: ['note'],
          source: {
            documentId: 'doc-1',
            documentTitle: 'deck',
            page: 1,
            exactQuote: 'quote',
            quote: 'quote',
          },
        },
      },
      single,
    )
    expect(event.type).toBe('card.suggested')
    expect(event.turnId).toBe('turn-1')
    expect(event.draft.title).not.toContain(single)
    expect(event.draft.body).not.toContain(single)
    expect(event.draft.tags[0]).not.toContain(single)
    expect(event.draft.source?.documentId).toBe('doc-1')
    expect(event.draft.source?.page).toBe(1)

    const history = sanitizeHistoryMessages(
      [
        { role: 'user', content: 'hello there', timestamp: 1 },
        assistant({
          api: 'openai-completions',
          provider: 'deepseek',
          model: 'deepseek-chat',
          content: [
            { type: 'text', text: 'text content' },
            {
              type: 'toolCall',
              id: 'external-id',
              name: 'read_document_context',
              arguments: { page: 1, radius: 0 },
            },
          ],
        }),
      ],
      single,
    )
    expect(history[0]!.role).toBe('user')
    expect((history[0] as { content: string }).content).not.toContain(single)
    const assistantMessage = history[1] as AssistantMessage
    expect(assistantMessage.role).toBe('assistant')
    expect(assistantMessage.api).toBe('openai-completions')
    expect(assistantMessage.provider).toBe('deepseek')
    expect(assistantMessage.model).toBe('deepseek-chat')
    expect(assistantMessage.content[0]).toMatchObject({ type: 'text' })
    expect((assistantMessage.content[0] as { text: string }).text).not.toContain(single)
    const call = assistantMessage.content[1] as { type: string; name: string; arguments: Record<string, unknown> }
    expect(call.type).toBe('toolCall')
    expect(call.name).toBe('read_document_context')
    expect(call.arguments).toEqual({ page: 1, radius: 0 })
  })
})
