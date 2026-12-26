import { createHash } from 'node:crypto'
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { AgentStreamEvent, AgentTurnRequest } from '../shared/agent.ts'
import type { StudyDocument } from '../shared/document.ts'
import type { CardSearchResult, SearchCardsRequest } from '../shared/ipc.ts'
import { buildTextPdf } from './pdf-fixtures.ts'
import { AGENT_ROLES, AGENT_ROLE_LIST, roleTools } from './roles.ts'
import { createAgentTools, createRoleTools, MAX_CARD_EXCERPT, type AgentToolStorage } from './tools.ts'

const workerUrl = new URL('./pdf-text-worker.ts', import.meta.url)
const directories: string[] = []

afterEach(async () => {
  for (const dir of directories.splice(0)) await rm(dir, { recursive: true, force: true })
})

async function workspace() {
  // Import stores canonical paths; resolve Windows 8.3 short temp dirs (RUNNER~1) like production.
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'sova-agent-tools-')))
  directories.push(dir)
  return dir
}

function sha256(bytes: Buffer) {
  return createHash('sha256').update(bytes).digest('hex')
}

function makeStorage(options: {
  id?: string
  title?: string
  filePath: string
  contentHash: string
  pageCount: number
  cards?: CardSearchResult[]
}) {
  const document: StudyDocument = {
    id: options.id ?? 'doc-1',
    spaceId: 'space-1',
    title: options.title ?? '线性代数讲义',
    kind: 'pdf',
    filePath: options.filePath,
    contentHash: options.contentHash,
    pageCount: options.pageCount,
    lastReadPage: 1,
    tags: [],
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  }
  const calls = {
    getDocumentFile: [] as string[],
    listDocuments: 0,
    searchCards: [] as SearchCardsRequest[],
  }
  const storage: AgentToolStorage = {
    async getDocumentFile(id) {
      calls.getDocumentFile.push(id)
      return id === document.id
        ? { id: document.id, filePath: document.filePath, contentHash: document.contentHash }
        : null
    },
    async listDocuments() {
      calls.listDocuments++
      return [document]
    },
    async searchCards(request) {
      calls.searchCards.push(request)
      return (options.cards ?? []).slice()
    },
  }
  return { storage, document, calls }
}

function contentText(result: { content: unknown[] }) {
  return (result.content[0] as { text: string }).text
}

function baseRequest(overrides: Partial<AgentTurnRequest> = {}): AgentTurnRequest {
  return {
    sessionId: 'doc-1',
    turnId: 'turn-1',
    role: 'tutor',
    prompt: '请解释这一页',
    documentId: 'doc-1',
    currentPage: 2,
    ...overrides,
  }
}

function collectEvents() {
  const events: AgentStreamEvent[] = []
  return {
    events,
    emit: (event: Extract<AgentStreamEvent, { type: 'citation.added' | 'card.suggested' }>) => {
      events.push(event)
    },
  }
}

describe('role metadata and tool mounting matrix', () => {
  it('mounts the exact tool matrix per role', () => {
    expect(AGENT_ROLE_LIST.map((role) => role.id)).toEqual(['tutor', 'researcher', 'curator'])
    expect(roleTools('tutor')).toEqual(['read_document_context', 'create_knowledge_card'])
    expect(roleTools('researcher')).toEqual(['read_document_context', 'search_cards'])
    expect(roleTools('curator')).toEqual([
      'read_document_context',
      'search_cards',
      'create_knowledge_card',
    ])
    for (const role of AGENT_ROLE_LIST) {
      expect(AGENT_ROLES[role.id].systemPrompt).toContain(role.name)
      expect(AGENT_ROLES[role.id].systemPrompt).toContain('read_document_context')
      expect(AGENT_ROLES[role.id].systemPrompt).toContain('$...$')
    }
    const { storage } = makeStorage({
      filePath: '/missing/file.pdf',
      contentHash: '0'.repeat(64),
      pageCount: 1,
    })
    for (const role of AGENT_ROLE_LIST) {
      const names = createRoleTools({
        request: baseRequest({ role: role.id }),
        storage,
        emit: () => {},
      }).map((tool) => tool.name)
      expect(names).toEqual([...AGENT_ROLES[role.id].tools])
    }
  })
})

describe('create_knowledge_card tool', () => {
  it('builds a sourced draft and emits card.suggested without writing storage', async () => {
    const dir = await workspace()
    const bytes = buildTextPdf(['Gradient update'])
    const filePath = join(dir, 'card.pdf')
    await writeFile(filePath, bytes)
    const { storage, calls } = makeStorage({
      title: '优化方法讲义',
      filePath,
      contentHash: sha256(bytes),
      pageCount: 3,
    })
    const { events, emit } = collectEvents()
    const anchor = {
      documentId: 'doc-1',
      page: 2,
      exactQuote: '梯度下降沿负梯度方向更新参数',
      prefix: '前文',
      suffix: '后文',
      rects: [{ x: 0.1, y: 0.2, width: 0.3, height: 0.05 }],
    }
    const tools = createAgentTools({
      request: baseRequest({ selection: anchor, currentPage: 2 }),
      storage,
      emit,
    })
    const result = await tools.create_knowledge_card.execute('call-card', {
      title: '  梯度下降  ',
      body: '  参数更新规则为 $\\theta_{t+1}=\\theta_t-\\eta\\nabla L$。  ',
      tags: [' 数学 ', '数学', '', '优化'],
      page: 2,
    })
    expect(contentText(result)).toContain('梯度下降')
    expect(events).toHaveLength(1)
    const event = events[0]!
    expect(event.type).toBe('card.suggested')
    if (event.type !== 'card.suggested') throw new Error('expected card draft')
    expect(event.draft.title).toBe('梯度下降')
    expect(event.draft.body).toContain('\\theta_{t+1}')
    expect(event.draft.tags).toEqual(['数学', '优化'])
    // Same page and unchanged quote inherits original selection geometry.
    expect(event.draft.source).toMatchObject({
      documentId: 'doc-1',
      documentTitle: '优化方法讲义',
      page: 2,
      exactQuote: anchor.exactQuote,
      quote: anchor.exactQuote,
      prefix: '前文',
      suffix: '后文',
      rects: anchor.rects,
    })
    expect('createCard' in storage).toBe(false)
    expect(calls.listDocuments).toBe(1)

    events.length = 0
    await tools.create_knowledge_card.execute('call-2', {
      title: '替换引用',
      body: '内容',
      sourceQuote: '  梯度更新公式  ',
      page: 2,
    })
    const replaced = events[0]
    if (!replaced || replaced.type !== 'card.suggested') throw new Error('expected card draft')
    expect(replaced.draft.source).toMatchObject({
      page: 2,
      exactQuote: '梯度更新公式',
      quote: '梯度更新公式',
    })
    expect(replaced.draft.source?.rects).toBeUndefined()
    expect(replaced.draft.source?.prefix).toBeUndefined()
    expect(replaced.draft.source?.suffix).toBeUndefined()
    expect(replaced.draft.source?.startOffset).toBeUndefined()
    expect(replaced.draft.source?.endOffset).toBeUndefined()
    expect(replaced.draft.tags).toEqual([])

    events.length = 0
    await tools.create_knowledge_card.execute('call-3', {
      title: '换页卡片',
      body: '内容',
      page: 3,
    })
    const moved = events[0]
    if (!moved || moved.type !== 'card.suggested') throw new Error('expected card draft')
    expect(moved.draft.source).toMatchObject({
      page: 3,
      documentTitle: '优化方法讲义',
      exactQuote: anchor.exactQuote,
    })
    expect(moved.draft.source?.rects).toBeUndefined()
    expect(moved.draft.source?.prefix).toBeUndefined()
    expect(moved.draft.source?.startOffset).toBeUndefined()

    events.length = 0
    await tools.create_knowledge_card.execute('call-4', {
      title: '同样引用',
      body: '内容',
      sourceQuote: `  ${anchor.exactQuote}  `,
      page: 2,
    })
    const sameQuote = events[0]
    if (!sameQuote || sameQuote.type !== 'card.suggested') throw new Error('expected card draft')
    expect(sameQuote.draft.source).toMatchObject({
      page: 2,
      exactQuote: anchor.exactQuote,
      prefix: '前文',
      suffix: '后文',
      rects: anchor.rects,
    })

    events.length = 0
    await tools.create_knowledge_card.execute('call-5', {
      title: '越界页码',
      body: '内容',
      page: 99,
    })
    const clamped = events[0]
    if (!clamped || clamped.type !== 'card.suggested') throw new Error('expected card draft')
    expect(clamped.draft.source).toMatchObject({
      page: 3,
      documentTitle: '优化方法讲义',
    })
    expect(clamped.draft.source?.rects).toBeUndefined()
  }, 20_000)

  it('clears inherited selection geometry when redaction changes the quote', async () => {
    const dir = await workspace()
    const bytes = buildTextPdf(['Gradient update'])
    const filePath = join(dir, 'redacted-card.pdf')
    await writeFile(filePath, bytes)
    const { storage } = makeStorage({
      title: '优化方法讲义',
      filePath,
      contentHash: sha256(bytes),
      pageCount: 3,
    })
    const { events, emit } = collectEvents()
    const secret = 'sk-coords-secret'
    const redactText = (text: string) => text.replaceAll(secret, '[redacted]')
    const anchor = {
      documentId: 'doc-1',
      page: 2,
      exactQuote: `原句包含 ${secret}`,
      prefix: '前文',
      suffix: '后文',
      startOffset: 1,
      endOffset: 5,
      rects: [{ x: 0.1, y: 0.2, width: 0.3, height: 0.05 }],
    }
    const tools = createAgentTools({
      request: baseRequest({ selection: anchor, currentPage: 2 }),
      storage,
      emit,
      redactText,
    })
    await tools.create_knowledge_card.execute('call-redacted', {
      title: '脱敏卡片',
      body: '正文',
      page: 2,
    })
    const redactedDraft = events[0]
    if (!redactedDraft || redactedDraft.type !== 'card.suggested') throw new Error('expected draft')
    expect(redactedDraft.draft.source).toMatchObject({
      page: 2,
      exactQuote: '原句包含 [redacted]',
      quote: '原句包含 [redacted]',
    })
    expect(redactedDraft.draft.source?.rects).toBeUndefined()
    expect(redactedDraft.draft.source?.prefix).toBeUndefined()
    expect(redactedDraft.draft.source?.suffix).toBeUndefined()
    expect(redactedDraft.draft.source?.startOffset).toBeUndefined()
    expect(redactedDraft.draft.source?.endOffset).toBeUndefined()

    events.length = 0
    const cleanAnchor = { ...anchor, exactQuote: '不含敏感词的原句' }
    const cleanTools = createAgentTools({
      request: baseRequest({ selection: cleanAnchor, currentPage: 2 }),
      storage,
      emit,
      redactText,
    })
    await cleanTools.create_knowledge_card.execute('call-clean', {
      title: '正常卡片',
      body: '正文',
      page: 2,
    })
    const cleanDraft = events[0]
    if (!cleanDraft || cleanDraft.type !== 'card.suggested') throw new Error('expected draft')
    expect(cleanDraft.draft.source).toMatchObject({
      page: 2,
      exactQuote: '不含敏感词的原句',
      prefix: '前文',
      suffix: '后文',
      startOffset: 1,
      endOffset: 5,
      rects: anchor.rects,
    })
  }, 20_000)

  it('omits source without document context and validates blank inputs', async () => {
    const dir = await workspace()
    const bytes = buildTextPdf(['x'])
    const filePath = join(dir, 'plain.pdf')
    await writeFile(filePath, bytes)
    const { storage } = makeStorage({ filePath, contentHash: sha256(bytes), pageCount: 1 })
    const { events, emit } = collectEvents()
    const tools = createAgentTools({
      request: {
        sessionId: 'global',
        turnId: 'turn-x',
        role: 'curator',
        prompt: '整理一下',
      },
      storage,
      emit,
    })
    await tools.create_knowledge_card.execute('call-1', { title: '通用笔记', body: '正文' })
    const event = events[0]
    if (!event || event.type !== 'card.suggested') throw new Error('expected card draft')
    expect(event.draft.source).toBeUndefined()
    await expect(
      tools.create_knowledge_card.execute('call-2', { title: '   ', body: '正文' }),
    ).rejects.toThrow('标题不能为空')
    await expect(
      tools.create_knowledge_card.execute('call-3', { title: '标题', body: '   ' }),
    ).rejects.toThrow('正文不能为空')
  }, 20_000)
})

describe('search_cards tool', () => {
  it('keeps personal goals and journal content out of tool text and details', async () => {
    const { storage } = makeStorage({
      filePath: join(await workspace(), 'search.pdf'),
      contentHash: '0'.repeat(64),
      pageCount: 1,
      cards: ['sova:goal', 'sova:journal', '课程'].map((tag, index) => ({
        card: {
          id: String(index), title: tag, tags: ['其他', tag], relatedCardIds: [],
          body: index === 2 ? '公开笔记' : '个人内容',
          createdAt: '2026-01-01', updatedAt: '2026-01-01',
        },
        snippet: index === 2 ? '笔记' : '个人摘要',
      })),
    })
    const tools = createAgentTools({
      request: baseRequest({ role: 'researcher' }), storage, emit: collectEvents().emit,
    })
    const result = await tools.search_cards.execute('search', { query: '笔记' })
    expect(contentText(result)).toContain('公开笔记')
    expect(JSON.stringify(result)).not.toMatch(/sova:goal|sova:journal|个人内容|个人摘要/)
  })

  it('limits result count and trims body/snippet excerpts to 300 characters', async () => {
    const longBody = 'b'.repeat(500)
    const longSnippet = 's'.repeat(500)
    const cards: CardSearchResult[] = Array.from({ length: 10 }, (_, index) => ({
      card: {
        id: `card-${index}`,
        title: `卡片 ${index}`,
        body: longBody,
        tags: ['数学'],
        source: {
          documentId: 'doc-1',
          documentTitle: '讲义',
          page: 2,
          exactQuote: '原文',
        },
        relatedCardIds: [],
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
      snippet: longSnippet,
    }))
    const dir = await workspace()
    const { storage, calls } = makeStorage({
      filePath: join(dir, 'search.pdf'),
      contentHash: '0'.repeat(64),
      pageCount: 1,
      cards,
    })
    const { events, emit } = collectEvents()
    const tools = createAgentTools({
      request: baseRequest({ role: 'researcher' }),
      storage,
      emit,
    })
    const result = await tools.search_cards.execute('call-1', { query: ' 梯度 ' })
    expect(calls.searchCards).toEqual([{ query: '梯度', limit: 5 }])
    const details = result.details as {
      results: { body: string; snippet?: string }[]
    }
    expect(details.results).toHaveLength(5)
    for (const item of details.results) {
      expect(Array.from(item.body).length).toBeLessThanOrEqual(MAX_CARD_EXCERPT)
      expect(Array.from(item.snippet ?? '').length).toBeLessThanOrEqual(MAX_CARD_EXCERPT)
      expect(item.body.endsWith('…')).toBe(true)
      expect(item.snippet?.endsWith('…')).toBe(true)
    }
    const text = contentText(result)
    expect(text).toContain('找到 5 张相关卡片')
    expect(text).not.toContain('b'.repeat(301))
    expect(text).not.toContain('s'.repeat(301))

    const capped = await tools.search_cards.execute('call-2', { query: '梯度', limit: 99 })
    expect(calls.searchCards.at(-1)).toEqual({ query: '梯度', limit: 8 })
    expect((capped.details as { results: unknown[] }).results).toHaveLength(8)

    const blank = await tools.search_cards.execute('call-3', { query: '   ' })
    expect(contentText(blank)).toContain('请输入检索关键词')
    expect(calls.searchCards).toHaveLength(2)
    expect(events).toEqual([])
  })

  it('returns a fallback message when storage search fails', async () => {
    const dir = await workspace()
    const { storage } = makeStorage({
      filePath: join(dir, 'err.pdf'),
      contentHash: '0'.repeat(64),
      pageCount: 1,
    })
    storage.searchCards = async () => {
      throw new Error('storage down')
    }
    const tools = createAgentTools({
      request: baseRequest({ role: 'curator' }),
      storage,
      emit: () => {},
    })
    const result = await tools.search_cards.execute('call-1', { query: '梯度' })
    expect(contentText(result)).toContain('检索暂时不可用')
    expect(result.details).toEqual({ results: [] })
  })
})
