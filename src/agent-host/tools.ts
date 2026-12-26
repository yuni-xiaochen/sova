import type { AgentTool } from '@mariozechner/pi-agent-core'
import { Type } from 'typebox'
import type { AgentTurnRequest, AgentStreamEvent } from '../shared/agent.ts'
import { resolveAuthorizedDocumentId } from '../shared/agent.ts'
import type { StudyDocument } from '../shared/document.ts'
import type { CardSearchResult, SearchCardsRequest } from '../shared/ipc.ts'
import type { CardSourceRef } from '../shared/knowledge.ts'
import { hasPersonalTag } from '../shared/personal-entries.ts'
import { readPdfContext, type PdfAssetPaths, type PdfContextStorage, type PdfContextResult } from './pdf-context.ts'
import { roleTools, type AgentToolName } from './roles.ts'

export const DEFAULT_SEARCH_LIMIT = 5
export const MAX_SEARCH_LIMIT = 8
export const MAX_CARD_EXCERPT = 300
const MAX_QUOTE_CHARS = 120

export interface AgentToolStorage extends PdfContextStorage {
  searchCards(request: SearchCardsRequest): Promise<CardSearchResult[]>
}

export interface AgentToolPdfOptions {
  timeoutMs?: number
  maxChars?: number
  workerUrl?: URL
  assets?: Partial<PdfAssetPaths>
}

export interface AgentToolRuntime {
  request: AgentTurnRequest
  storage: AgentToolStorage
  emit: (event: Extract<AgentStreamEvent, { type: 'citation.added' | 'card.suggested' }>) => void
  signal?: AbortSignal
  pdf?: AgentToolPdfOptions
  /** Optional current-turn secret redactor applied to model arguments and emitted data. */
  redactText?: (text: string) => string
}

export const authorizedDocumentId = resolveAuthorizedDocumentId

function truncateChars(text: string, max: number) {
  const chars = Array.from(text)
  if (chars.length <= max) return text
  if (max <= 1) return max === 1 ? '…' : ''
  return chars.slice(0, max - 1).join('') + '…'
}

function clipQuote(text: string) {
  return truncateChars(text.replace(/\s+/g, ' ').trim(), MAX_QUOTE_CHARS)
}

function textResult<T>(text: string, details: T) {
  return { content: [{ type: 'text' as const, text }], details }
}

const readDocumentSchema = Type.Object({
  page: Type.Optional(Type.Integer({ minimum: 1 })),
  radius: Type.Optional(Type.Union([Type.Literal(0), Type.Literal(1)])),
})

const createCardSchema = Type.Object({
  title: Type.String({ minLength: 1, maxLength: 120 }),
  body: Type.String({ minLength: 1, maxLength: 8000 }),
  tags: Type.Optional(Type.Array(Type.String({ maxLength: 40 }), { maxItems: 10 })),
  sourceQuote: Type.Optional(Type.String({ maxLength: 2000 })),
  page: Type.Optional(Type.Integer({ minimum: 1 })),
})

const searchCardsSchema = Type.Object({
  query: Type.String({ minLength: 1, maxLength: 500 }),
  limit: Type.Optional(Type.Integer({ minimum: 1, maximum: MAX_SEARCH_LIMIT })),
})

function describeContextFailure(result: PdfContextResult): string {
  return result.message || '无法读取当前文档上下文。'
}

/**
 * Rebuilds tool arguments strictly from the tool's schema whitelist. Unknown keys
 * (which could smuggle credentials as property names) are dropped, and only declared
 * string content fields are redacted.
 */
export function sanitizeToolArguments(
  toolName: string,
  args: unknown,
  redact?: (text: string) => string,
): Record<string, unknown> {
  const clean = redact ?? ((text: string) => text)
  const record =
    args && typeof args === 'object' && !Array.isArray(args)
      ? (args as Record<string, unknown>)
      : {}
  const output: Record<string, unknown> = {}
  const copyText = (key: string) => {
    if (typeof record[key] === 'string') output[key] = clean(record[key] as string)
  }
  const copyNumber = (key: string) => {
    const value = record[key]
    if (typeof value === 'number' && Number.isFinite(value)) output[key] = value
    else if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) {
      output[key] = clean(value)
    }
  }
  switch (toolName) {
    case 'read_document_context':
      copyNumber('page')
      copyNumber('radius')
      break
    case 'create_knowledge_card':
      copyText('title')
      copyText('body')
      copyText('sourceQuote')
      copyNumber('page')
      if (Array.isArray(record.tags)) {
        output.tags = record.tags
          .filter((item): item is string => typeof item === 'string')
          .map(clean)
      }
      break
    case 'search_cards':
      copyText('query')
      copyNumber('limit')
      break
    default:
      break
  }
  return output
}

export function createAgentTools(runtime: AgentToolRuntime) {
  const { request, storage, emit, signal } = runtime
  const documentId = resolveAuthorizedDocumentId(request)
  const selection =
    request.selection && request.selection.documentId.trim() === documentId
      ? request.selection
      : undefined
  const fallbackPage = selection?.page ?? request.currentPage ?? 1
  const redact = runtime.redactText ?? ((text: string) => text)

  function sanitizePdfResult(result: PdfContextResult): PdfContextResult {
    if (!runtime.redactText) return result
    return {
      ...result,
      text: redact(result.text),
      pages: result.pages.map((item) => ({ ...item, text: redact(item.text) })),
      ...(result.message ? { message: redact(result.message) } : {}),
    }
  }

  let metaPromise: Promise<StudyDocument | undefined> | undefined
  function loadDocumentMeta() {
    if (!documentId) return Promise.resolve(undefined)
    metaPromise ??= storage
      .listDocuments({})
      .then((documents) => documents.find((item) => item.id === documentId))
      .catch(() => undefined)
    return metaPromise
  }

  const readDocumentContext: AgentTool<typeof readDocumentSchema, PdfContextResult> = {
    name: 'read_document_context',
    label: '读取文档上下文',
    description:
      '读取当前对话已授权 PDF 文档指定页及前后相邻页的文本内容（仅接受页码，不接受文件路径）。',
    parameters: readDocumentSchema,
    async execute(_toolCallId, params, toolSignal) {
      if (!documentId) {
        const result: PdfContextResult = {
          status: 'unauthorized',
          documentId: '',
          documentTitle: '当前文档',
          page: Math.max(1, Math.trunc(params.page ?? fallbackPage)),
          pageCount: 1,
          pages: [],
          text: '',
          truncated: false,
          message: '当前对话没有绑定授权文档，无法读取原文。',
        }
        return textResult(result.message!, result)
      }
      const result = sanitizePdfResult(
        await readPdfContext({
          storage,
          authorizedDocumentId: documentId,
          page: params.page ?? fallbackPage,
          radius: params.radius ?? 1,
          signal: toolSignal ?? signal,
          ...(runtime.pdf ?? {}),
        }),
      )
      if (result.pages.length > 0) {
        for (const item of result.pages) {
          if (!item.text) continue
          const exactQuote = clipQuote(item.text)
          if (!exactQuote) continue
          emit({
            type: 'citation.added',
            turnId: request.turnId,
            citation: {
              label: redact(`${result.documentTitle} P.${item.page}`),
              anchor: {
                documentId: result.documentId,
                page: item.page,
                exactQuote,
              },
            },
          })
        }
      }
      const content =
        result.status === 'ok' || result.status === 'empty'
          ? result.text
          : describeContextFailure(result)
      return textResult(content, result)
    },
  }

  const createKnowledgeCard: AgentTool<typeof createCardSchema, { draft: unknown }> = {
    name: 'create_knowledge_card',
    label: '生成知识卡片草稿',
    description: '把解释或要点整理为知识卡片草稿（仅生成草稿，不会静默写入数据库，等待用户确认保存）。',
    parameters: createCardSchema,
    async execute(_toolCallId, params) {
      const title = redact(params.title.trim().slice(0, 120))
      const body = redact(params.body.trim())
      if (!title) throw new Error('卡片标题不能为空')
      if (!body) throw new Error('卡片正文不能为空')
      const tags: string[] = []
      for (const raw of params.tags ?? []) {
        const tag = redact(raw.trim().slice(0, 40))
        if (tag && !tags.includes(tag)) tags.push(tag)
        if (tags.length >= 8) break
      }
      let source: CardSourceRef | undefined
      if (documentId) {
        const meta = await loadDocumentMeta()
        const pageCount = Math.max(1, Math.trunc(meta?.pageCount ?? 1) || 1)
        const page = Math.min(Math.max(1, Math.trunc(params.page ?? fallbackPage) || 1), pageCount)
        const providedQuote = params.sourceQuote?.trim()
        const rawSelectionQuote = selection?.exactQuote.trim()
        const quote = redact(providedQuote || rawSelectionQuote || title)
        const inheritSelection = Boolean(
          selection &&
            page === selection.page &&
            rawSelectionQuote !== undefined &&
            quote === rawSelectionQuote,
        )
        source = {
          documentId,
          documentTitle: redact(meta?.title?.trim() || '当前文档'),
          page,
          exactQuote: quote,
          quote,
          ...(inheritSelection && selection
            ? {
                prefix: selection.prefix === undefined ? undefined : redact(selection.prefix),
                suffix: selection.suffix === undefined ? undefined : redact(selection.suffix),
                startOffset: selection.startOffset,
                endOffset: selection.endOffset,
                rects: selection.rects,
              }
            : {}),
        }
      }
      const draft = {
        title,
        body,
        tags,
        ...(source ? { source } : {}),
      }
      emit({ type: 'card.suggested', turnId: request.turnId, draft })
      return textResult(
        `已生成知识卡片草稿《${title}》，等待用户在界面中确认保存。`,
        { draft },
      )
    },
  }

  const searchCardsTool: AgentTool<typeof searchCardsSchema, { results: unknown[] }> = {
    name: 'search_cards',
    label: '检索知识卡片',
    description: '按关键词检索本地知识卡片库，返回最相关的少量卡片摘要（默认 5 条，最多 8 条）。',
    parameters: searchCardsSchema,
    async execute(_toolCallId, params) {
      const query = redact(params.query.trim())
      if (!query) return textResult('请输入检索关键词。', { results: [] })
      const limit = Math.min(
        MAX_SEARCH_LIMIT,
        Math.max(1, Math.trunc(params.limit ?? DEFAULT_SEARCH_LIMIT)),
      )
      let matches: CardSearchResult[]
      try {
        const cards = await storage.searchCards({ query, limit })
        matches = cards.filter(({ card }) => !hasPersonalTag(card.tags))
      } catch {
        return textResult('知识卡片检索暂时不可用，请稍后重试。', { results: [] })
      }
      const results = matches.slice(0, limit).map(({ card, snippet }) => ({
        cardId: card.id,
        title: redact(card.title),
        body: truncateChars(redact(card.body), MAX_CARD_EXCERPT),
        tags: card.tags.map(redact),
        ...(snippet !== undefined
          ? { snippet: truncateChars(redact(snippet), MAX_CARD_EXCERPT) }
          : {}),
        ...(card.source
          ? {
              source: {
                documentId: card.source.documentId,
                documentTitle: redact(card.source.documentTitle),
                page: card.source.page,
              },
            }
          : {}),
      }))
      if (results.length === 0) {
        return textResult(`未找到与「${truncateChars(query, 60)}」相关的知识卡片。`, { results })
      }
      const lines = [`找到 ${results.length} 张相关卡片：`]
      results.forEach((item, index) => {
        const tagText = item.tags.length ? ` [${item.tags.join('、')}]` : ''
        const sourceText = item.source
          ? `（来源：${item.source.documentTitle} P.${item.source.page}）`
          : ''
        lines.push(
          `${index + 1}. 《${item.title}》${tagText}${sourceText}\n   ${item.body || item.snippet || ''}`,
        )
      })
      return textResult(lines.join('\n'), { results })
    },
  }

  readDocumentContext.prepareArguments = (args) =>
    sanitizeToolArguments('read_document_context', args, runtime.redactText) as never
  createKnowledgeCard.prepareArguments = (args) =>
    sanitizeToolArguments('create_knowledge_card', args, runtime.redactText) as never
  searchCardsTool.prepareArguments = (args) =>
    sanitizeToolArguments('search_cards', args, runtime.redactText) as never

  return {
    read_document_context: readDocumentContext,
    create_knowledge_card: createKnowledgeCard,
    search_cards: searchCardsTool,
  } satisfies Record<AgentToolName, AgentTool<any, any>>
}

export function createRoleTools(runtime: AgentToolRuntime): AgentTool<any, any>[] {
  const tools = createAgentTools(runtime)
  return roleTools(runtime.request.role).map((name) => tools[name])
}
