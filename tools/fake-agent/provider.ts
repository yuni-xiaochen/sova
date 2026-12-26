import type {
  AgentCardDraft,
  AgentProvider,
  AgentRoleId,
  AgentStreamEvent,
  AgentTurnRequest,
} from '../../src/shared/index.ts'

function sleep(ms: number, signal?: AbortSignal): Promise<boolean> {
  if (signal?.aborted) return Promise.resolve(false)
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve(true)
    }, ms)
    function onAbort() {
      clearTimeout(timer)
      resolve(false)
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

interface RoleScript {
  thinking: (page: number) => string
  chunks: (quote: string) => string[]
  cardPrefix: string
}

const SCRIPTS: Record<AgentRoleId, RoleScript> = {
  tutor: {
    thinking: (page) => `正在结合第 ${page} 页上下文拆解选中概念，并准备直觉解释与公式说明……`,
    chunks: (quote) => [
      `### 概念拆解（伴读助教）\n\n`,
      `你选中的「${quote}」可以从直觉和数学两层理解：\n`,
      `1. **直觉理解**：参数更新沿着损失函数下降最快的方向移动，步长由学习率 $\\eta$ 控制。\n`,
      `2. **数学表达**：一阶更新规则可以写成\n$$\\theta_{t+1} = \\theta_t - \\eta \\nabla_\\theta \\mathcal{L}(\\theta_t)$$\n`,
      `3. **关键注意点**：当学习率 $\\eta$ 过大时，更新可能越过极小值导致震荡；过小则收敛缓慢。\n`,
    ],
    cardPrefix: '概念笔记',
  },
  researcher: {
    thinking: (page) => `正在从第 ${page} 页原文梳理研究问题、方法假设与证据链……`,
    chunks: (quote) => [
      `### 研究视角（科研助手）\n\n`,
      `围绕「${quote}」，可以把材料拆成研究问题、方法与证据三层：\n`,
      `- **研究目标**：最小化经验风险 $\\mathcal{L}(\\theta)=\\frac{1}{N}\\sum_{i=1}^{N}\\ell_i(\\theta)$。\n`,
      `- **方法观察**：在局部区域内，一阶近似给出\n$$\\theta_{t+1} = \\theta_t - \\eta \\nabla_\\theta \\mathcal{L}(\\theta_t)$$\n`,
      `- **可验证方向**：比较 $\\eta$ 的衰减策略对收敛稳定性的影响，并记录实验条件与基线。\n`,
    ],
    cardPrefix: '研究笔记',
  },
  curator: {
    thinking: (page) => `正在提炼第 ${page} 页要点，并整理为便于复习的结构化知识卡片……`,
    chunks: (quote) => [
      `### 知识卡片提炼（知识整理员）\n\n`,
      `- **关键词**：${quote.slice(0, 32)}\n`,
      `- **核心公式**：梯度下降更新规则 $$\\theta_{t+1} = \\theta_t - \\eta \\nabla_\\theta \\mathcal{L}(\\theta_t)$$，其中 $\\nabla_\\theta \\mathcal{L}(\\theta_t)$ 是当前参数的梯度。\n`,
      `- **复习线索**：用自己的话解释学习率 $\\eta$ 的作用，并补充一个具体例子。\n`,
    ],
    cardPrefix: '知识卡片',
  },
}

/**
 * Zero-token scripted agent provider for UI development, streaming tests, and perf benchmarks.
 */
export class FakeAgentProvider implements AgentProvider {
  readonly id = 'fake-agent'
  private readonly chunkDelayMs: number
  private readonly controllers = new Set<AbortController>()
  private disposed = false

  constructor(chunkDelayMs = 20) {
    this.chunkDelayMs = chunkDelayMs
  }

  dispose() {
    if (this.disposed) return
    this.disposed = true
    for (const controller of [...this.controllers]) controller.abort()
    this.controllers.clear()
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
    if (this.disposed) {
      yield {
        type: 'turn.error',
        turnId: request.turnId,
        code: 'CANCELLED',
        message: 'Provider disposed',
      }
      return
    }
    const controller = new AbortController()
    this.controllers.add(controller)
    const forwardAbort = () => controller.abort(signal?.reason)
    if (signal?.aborted) forwardAbort()
    else signal?.addEventListener('abort', forwardAbort, { once: true })
    const stop = { signal: controller.signal }
    try {
      const quote = request.selection?.exactQuote?.trim() || request.prompt.trim()
      const page = Math.max(1, Math.trunc(request.selection?.page ?? request.currentPage ?? 1))
      const boundDocumentId = request.selection?.documentId ?? request.documentId
      const hasDocument = Boolean(boundDocumentId && boundDocumentId.trim())
      const script = SCRIPTS[request.role] ?? SCRIPTS.tutor

      yield {
        type: 'delta.thinking',
        turnId: request.turnId,
        text: script.thinking(page),
      }
      if (!(await sleep(this.chunkDelayMs, stop.signal))) {
        yield {
          type: 'turn.error',
          turnId: request.turnId,
          code: 'CANCELLED',
          message: 'Turn cancelled',
        }
        return
      }

      const chunks = script.chunks(quote)
      for (const chunk of chunks) {
        yield { type: 'delta.text', turnId: request.turnId, text: chunk }
        if (!(await sleep(this.chunkDelayMs, stop.signal))) {
          yield {
            type: 'turn.error',
            turnId: request.turnId,
            code: 'CANCELLED',
            message: 'Turn cancelled',
          }
          return
        }
      }

      if (hasDocument) {
        yield {
          type: 'citation.added',
          turnId: request.turnId,
          citation: {
            label: `原文档 P.${page}`,
            anchor: { documentId: boundDocumentId!, page, exactQuote: quote },
          },
        }
      }

      const source = hasDocument
        ? {
            documentId: boundDocumentId!,
            documentTitle: '当前文档',
            page,
            exactQuote: quote,
            quote,
            ...(request.selection
              ? {
                  prefix: request.selection.prefix,
                  suffix: request.selection.suffix,
                  startOffset: request.selection.startOffset,
                  endOffset: request.selection.endOffset,
                  rects: request.selection.rects,
                }
              : {}),
          }
        : undefined
      const draft: AgentCardDraft = {
        title: `${script.cardPrefix}：${quote.slice(0, 24)}`,
        body: chunks.join(''),
        tags: [request.role, request.action ?? 'note'],
        ...(source ? { source } : {}),
      }

      yield {
        type: 'card.suggested',
        turnId: request.turnId,
        draft,
      }

      yield {
        type: 'turn.completed',
        turnId: request.turnId,
        completedAt: new Date().toISOString(),
      }
    } finally {
      this.controllers.delete(controller)
      signal?.removeEventListener('abort', forwardAbort)
    }
  }
}
