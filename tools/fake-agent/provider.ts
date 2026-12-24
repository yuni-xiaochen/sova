import type { AgentProvider, AgentStreamEvent, AgentTurnRequest } from '../../src/shared/index.ts'

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('Aborted'))
      return
    }
    const timer = setTimeout(resolve, ms)
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(timer)
        reject(new Error('Aborted'))
      },
      { once: true },
    )
  })
}

/**
 * Zero-token scripted agent provider for UI development, streaming tests, and perf benchmarks.
 */
export class FakeAgentProvider implements AgentProvider {
  readonly id = 'fake-agent'
  private readonly chunkDelayMs: number

  constructor(chunkDelayMs = 20) {
    this.chunkDelayMs = chunkDelayMs
  }

  async *streamTurn(
    request: AgentTurnRequest,
    signal?: AbortSignal,
  ): AsyncIterable<AgentStreamEvent> {
    yield {
      type: 'turn.started',
      turnId: request.turnId,
      role: request.role,
      startedAt: new Date().toISOString(),
    }

    const quote = request.selection?.exactQuote ?? request.prompt
    const page = request.selection?.page ?? 1
    const docId = request.selection?.documentId ?? 'demo-doc'

    yield {
      type: 'delta.thinking',
      turnId: request.turnId,
      text: `正在结合第 ${page} 页上下文分析选中片段……`,
    }
    await sleep(this.chunkDelayMs, signal)

    const chunks = [
      `### 概念拆解（角色：${request.role}）\n\n`,
      `你选中的片段「${quote}」核心含义可以拆成两层：\n`,
      `1. **直觉理解**：它定义了局部变化率与优化方向之间的映射关系。\n`,
      `2. **关键注意点**：在离散化或高维情形下，需要留意数值稳定性与边界条件。\n`,
    ]

    for (const chunk of chunks) {
      yield { type: 'delta.text', turnId: request.turnId, text: chunk }
      await sleep(this.chunkDelayMs, signal)
    }

    yield {
      type: 'citation.added',
      turnId: request.turnId,
      citation: {
        label: `原文档 P.${page}`,
        anchor: { documentId: docId, page, exactQuote: quote },
      },
    }

    yield {
      type: 'card.suggested',
      turnId: request.turnId,
      draft: {
        title: `概念笔记：${quote.slice(0, 24)}`,
        body: chunks.join(''),
        tags: [request.role, request.action ?? 'note'],
      },
    }

    yield {
      type: 'turn.completed',
      turnId: request.turnId,
      completedAt: new Date().toISOString(),
    }
  }
}
