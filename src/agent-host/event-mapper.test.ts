import { describe, expect, it, vi } from 'vitest'
import { createEventMapper, summarizeToolCall } from './event-mapper.ts'

const base = { turnId: 't1', role: 'tutor' as const, now: () => '2026-01-01T00:00:00.000Z' }

describe('AgentEventMapper', () => {
  it('maps SDK stream events to AgentStreamEvents with a single turn.started', () => {
    const mapper = createEventMapper(base)
    const events = [
      ...mapper.push({ type: 'agent_start' }),
      ...mapper.push({
        type: 'message_update',
        assistantMessageEvent: { type: 'thinking_delta', delta: '思考中' },
      }),
      ...mapper.push({
        type: 'message_update',
        assistantMessageEvent: { type: 'text_delta', delta: '你好' },
      }),
      ...mapper.push({
        type: 'message_update',
        assistantMessageEvent: { type: 'text_delta', delta: '，世界' },
      }),
      ...mapper.push({
        type: 'tool_execution_start',
        toolCallId: 'call-1',
        toolName: 'read_document_context',
        args: { page: 2, radius: 1 },
      }),
      ...mapper.emit({
        type: 'citation.added',
        turnId: 't1',
        citation: {
          label: '讲义 P.2',
          anchor: { documentId: 'doc-1', page: 2, exactQuote: '原文' },
        },
      }),
      ...mapper.push({
        type: 'tool_execution_end',
        toolCallId: 'call-1',
        toolName: 'read_document_context',
        isError: false,
      }),
      ...mapper.emit({
        type: 'card.suggested',
        turnId: 't1',
        draft: { title: '卡片', body: '正文', tags: ['tutor'] },
      }),
      ...mapper.push({ type: 'agent_end', messages: [{ role: 'assistant', stopReason: 'stop' }] }),
    ]
    expect(events).toEqual([
      { type: 'turn.started', turnId: 't1', role: 'tutor', startedAt: '2026-01-01T00:00:00.000Z' },
      { type: 'delta.thinking', turnId: 't1', text: '思考中' },
      { type: 'delta.text', turnId: 't1', text: '你好' },
      { type: 'delta.text', turnId: 't1', text: '，世界' },
      {
        type: 'tool.started',
        turnId: 't1',
        toolCallId: 'tool-1',
        toolName: 'read_document_context',
        summary: '读取第 2 页及相邻页',
      },
      {
        type: 'citation.added',
        turnId: 't1',
        citation: { label: '讲义 P.2', anchor: { documentId: 'doc-1', page: 2, exactQuote: '原文' } },
      },
      {
        type: 'tool.completed',
        turnId: 't1',
        toolCallId: 'tool-1',
        toolName: 'read_document_context',
        ok: true,
        summary: '读取第 2 页及相邻页',
      },
      {
        type: 'card.suggested',
        turnId: 't1',
        draft: { title: '卡片', body: '正文', tags: ['tutor'] },
      },
      { type: 'turn.completed', turnId: 't1', completedAt: '2026-01-01T00:00:00.000Z' },
    ])
    expect(mapper.isTerminal).toBe(true)
    expect(mapper.outcome).toBe('completed')
  })

  it('enforces a single terminal event and drops late events after completion', () => {
    const mapper = createEventMapper(base)
    mapper.open()
    const completed = mapper.complete()
    expect(completed.map((event) => event.type)).toEqual(['turn.completed'])
    expect(mapper.complete()).toEqual([])
    expect(mapper.fail('PROVIDER_ERROR', 'late')).toEqual([])
    expect(mapper.cancel()).toEqual([])
    expect(
      mapper.push({
        type: 'message_update',
        assistantMessageEvent: { type: 'text_delta', delta: 'late' },
      }),
    ).toEqual([])
    expect(
      mapper.emit({ type: 'card.suggested', turnId: 't1', draft: { title: 'x', body: 'y', tags: [] } }),
    ).toEqual([])
    expect(mapper.outcome).toBe('completed')
  })

  it('maps SDK error and aborted stop reasons to terminal errors and sanitizes messages', () => {
    const sanitizeError = vi.fn((message: string) => message.replaceAll('secret', '[redacted]'))
    const mapper = createEventMapper({ ...base, sanitizeError })
    mapper.open()
    const errorEvents = mapper.push({
      type: 'turn_end',
      message: { role: 'assistant', stopReason: 'error', errorMessage: 'bad secret key' },
    })
    expect(errorEvents).toEqual([
      {
        type: 'turn.error',
        turnId: 't1',
        code: 'PROVIDER_ERROR',
        message: 'bad [redacted] key',
      },
    ])
    expect(sanitizeError).toHaveBeenCalledWith('bad secret key')
    expect(mapper.push({ type: 'agent_end', messages: [{ role: 'assistant', stopReason: 'error' }] })).toEqual([])
    expect(mapper.complete()).toEqual([])
    expect(mapper.outcome).toBe('error')

    const abortedMapper = createEventMapper(base)
    abortedMapper.open()
    expect(
      abortedMapper.push({ type: 'agent_end', messages: [{ role: 'assistant', stopReason: 'aborted' }] }),
    ).toEqual([
      { type: 'turn.error', turnId: 't1', code: 'CANCELLED', message: 'Turn cancelled' },
    ])
    expect(abortedMapper.outcome).toBe('cancelled')
    expect(abortedMapper.complete()).toEqual([])
  })

  it('handles missing API key style agent_end failures and normal completion', () => {
    const mapper = createEventMapper(base)
    const failed = mapper.push({
      type: 'agent_end',
      messages: [{ role: 'assistant', stopReason: 'error', errorMessage: 'No API key for provider' }],
    })
    expect(failed.map((event) => event.type)).toEqual(['turn.started', 'turn.error'])
    expect(failed[1]).toMatchObject({ code: 'PROVIDER_ERROR', message: 'No API key for provider' })

    const ok = createEventMapper(base)
    const events = ok.push({
      type: 'agent_end',
      messages: [
        { role: 'user' },
        { role: 'assistant', stopReason: 'toolUse' },
        { role: 'toolResult' },
        { role: 'assistant', stopReason: 'stop' },
      ],
    })
    expect(events.map((event) => event.type)).toEqual(['turn.started', 'turn.completed'])
  })

  it('summarizes tool calls for UI pills', () => {
    expect(summarizeToolCall('read_document_context', { page: 3, radius: 0 })).toBe('读取第 3 页')
    expect(summarizeToolCall('read_document_context', { page: 3, radius: 1 })).toBe(
      '读取第 3 页及相邻页',
    )
    expect(summarizeToolCall('create_knowledge_card', { title: '梯度下降' })).toBe(
      '生成卡片草稿：梯度下降',
    )
    expect(summarizeToolCall('search_cards', { query: '学习率' })).toBe('检索卡片：学习率')
    expect(summarizeToolCall('unknown', {})).toBeUndefined()
  })
})
