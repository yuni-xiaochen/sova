import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentStreamEvent, AgentTurnRequest } from '../shared/agent.ts'
import type { StudyDocument } from '../shared/document.ts'
import type { CardSearchResult, SearchCardsRequest } from '../shared/ipc.ts'
import { extractPdfText, type PdfjsLike } from './pdf-extract.ts'
import { buildEmptyPagePdf, buildTextPdf } from './pdf-fixtures.ts'
import { readPdfContext } from './pdf-context.ts'
import { AGENT_ROLES, AGENT_ROLE_LIST, roleTools } from './roles.ts'
import { createAgentTools, createRoleTools, MAX_CARD_EXCERPT, type AgentToolStorage } from './tools.ts'

const workerUrl = new URL('./pdf-text-worker.ts', import.meta.url)
const directories: string[] = []

afterEach(async () => {
  for (const dir of directories.splice(0)) await rm(dir, { recursive: true, force: true })
})

async function workspace() {
  const dir = await mkdtemp(join(tmpdir(), 'sova-agent-tools-'))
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

describe('read_document_context tool and pdf-context worker', () => {
  it('reads authorized page plus neighbors, clamps radius/page and emits citations', async () => {
    const dir = await workspace()
    const bytes = buildTextPdf([
      'Page one gradient descent',
      'Page two learning rate',
      'Page three convergence',
    ])
    const filePath = join(dir, 'textbook.pdf')
    await writeFile(filePath, bytes)
    const { storage, calls } = makeStorage({
      filePath,
      contentHash: sha256(bytes),
      pageCount: 3,
    })
    const { events, emit } = collectEvents()
    const runtime = { request: baseRequest(), storage, emit, pdf: { workerUrl } }
    const tools = createAgentTools(runtime)
    const result = await tools.read_document_context.execute('call-1', { page: 2, radius: 1 })
    expect(result.details).toMatchObject({
      status: 'ok',
      documentId: 'doc-1',
      documentTitle: '线性代数讲义',
      page: 2,
      pageCount: 3,
      truncated: false,
    })
    expect(result.details.pages.map((page: { page: number }) => page.page)).toEqual([1, 2, 3])
    const text = contentText(result)
    expect(text).toContain('Page one gradient descent')
    expect(text).toContain('Page two learning rate')
    expect(text).toContain('Page three convergence')
    const citations = events.filter((event) => event.type === 'citation.added')
    expect(citations.map((event) => event.citation.anchor.page)).toEqual([1, 2, 3])
    for (const event of citations) {
      if (event.type !== 'citation.added') continue
      expect(event.citation.anchor.documentId).toBe('doc-1')
      expect(event.citation.anchor.exactQuote.length).toBeGreaterThan(0)
    }

    events.length = 0
    const radiusZero = await tools.read_document_context.execute('call-2', { page: 99, radius: 0 })
    expect(radiusZero.details).toMatchObject({ page: 3, pageCount: 3 })
    expect(radiusZero.details.pages.map((page: { page: number }) => page.page)).toEqual([3])
    expect(events).toHaveLength(1)

    events.length = 0
    const clamped = await tools.read_document_context.execute('call-3', { page: 1, radius: 1 })
    expect(clamped.details.pages.map((page: { page: number }) => page.page)).toEqual([1, 2])
    expect(calls.getDocumentFile).toEqual(['doc-1', 'doc-1', 'doc-1'])
  }, 20_000)

  it('ignores path/documentId arguments from the model and refuses turns without an authorized document', async () => {
    const dir = await workspace()
    const bytes = buildTextPdf(['Authorized content'])
    const filePath = join(dir, 'authorized.pdf')
    await writeFile(filePath, bytes)
    const { storage, calls } = makeStorage({
      id: 'doc-auth',
      filePath,
      contentHash: sha256(bytes),
      pageCount: 1,
    })
    const { events, emit } = collectEvents()
    const tools = createAgentTools({
      request: baseRequest({ documentId: 'doc-auth', sessionId: 'doc-auth' }),
      storage,
      emit,
      pdf: { workerUrl },
    })
    await tools.read_document_context.execute('call-1', {
      page: 1,
      radius: 0,
      path: 'C:\\Windows\\win.ini',
      documentId: 'other-doc',
    } as never)
    expect(calls.getDocumentFile).toEqual(['doc-auth'])
    expect(events).toHaveLength(1)
    if (events[0]?.type === 'citation.added') {
      expect(events[0].citation.anchor.documentId).toBe('doc-auth')
    }

    const noDocEvents = collectEvents()
    const noDocStorage = makeStorage({
      filePath,
      contentHash: sha256(bytes),
      pageCount: 1,
    })
    const noDocTools = createAgentTools({
      request: baseRequest({ documentId: undefined, sessionId: 'global' }),
      storage: noDocStorage.storage,
      emit: noDocEvents.emit,
      pdf: { workerUrl },
    })
    const refused = await noDocTools.read_document_context.execute('call-2', { page: 1 })
    expect(refused.details).toMatchObject({ status: 'unauthorized' })
    expect(noDocStorage.calls.getDocumentFile).toEqual([])
    expect(noDocEvents.events).toEqual([])

    const unauthorized = await readPdfContext({
      storage,
      authorizedDocumentId: '',
      page: 1,
      workerUrl,
    })
    expect(unauthorized.status).toBe('unauthorized')
  }, 20_000)

  it('returns structured fallback results for missing, empty, corrupt and truncated documents', async () => {
    const dir = await workspace()
    const emptyBytes = buildEmptyPagePdf(2)
    const emptyPath = join(dir, 'empty.pdf')
    await writeFile(emptyPath, emptyBytes)
    const emptyStorage = makeStorage({
      filePath: emptyPath,
      contentHash: sha256(emptyBytes),
      pageCount: 2,
    })
    const emptyResult = await readPdfContext({
      storage: emptyStorage.storage,
      authorizedDocumentId: 'doc-1',
      page: 1,
      radius: 1,
      workerUrl,
    })
    expect(emptyResult.status).toBe('empty')
    expect(emptyResult.message).toContain('扫描')
    expect(emptyResult.pages).toHaveLength(2)

    const missing = await readPdfContext({
      storage: emptyStorage.storage,
      authorizedDocumentId: 'missing-doc',
      page: 1,
      workerUrl,
    })
    expect(missing.status).toBe('not_found')
    expect(missing.message).toBeTruthy()

    const goneStorage = makeStorage({
      filePath: join(dir, 'gone.pdf'),
      contentHash: sha256(emptyBytes),
      pageCount: 2,
    })
    const gone = await readPdfContext({
      storage: goneStorage.storage,
      authorizedDocumentId: 'doc-1',
      page: 1,
      workerUrl,
    })
    expect(gone.status).toBe('invalid')

    const corruptBytes = Buffer.from('%PDF-1.4\nthis is not a valid pdf body\n%%EOF\n', 'latin1')
    const corruptPath = join(dir, 'corrupt.pdf')
    await writeFile(corruptPath, corruptBytes)
    const corruptStorage = makeStorage({
      filePath: corruptPath,
      contentHash: sha256(corruptBytes),
      pageCount: 1,
    })
    const corrupt = await readPdfContext({
      storage: corruptStorage.storage,
      authorizedDocumentId: 'doc-1',
      page: 1,
      workerUrl,
    })
    expect(corrupt.status).not.toBe('ok')
    expect(['invalid', 'error']).toContain(corrupt.status)
    expect(corrupt.message).toBeTruthy()

    const mismatchStorage = makeStorage({
      filePath: corruptPath,
      contentHash: sha256(Buffer.from('different content')),
      pageCount: 1,
    })
    const mismatched = await readPdfContext({
      storage: mismatchStorage.storage,
      authorizedDocumentId: 'doc-1',
      page: 1,
      workerUrl,
    })
    expect(mismatched.status).toBe('invalid')
    expect(mismatched.message).toContain('内容已变化')

    const longPage = Array.from({ length: 60 }, () =>
      Array.from({ length: 10 }, () => 'gradient').join(' '),
    ).join('\n')
    const longBytes = buildTextPdf([longPage])
    const longPath = join(dir, 'long.pdf')
    await writeFile(longPath, longBytes)
    const longStorage = makeStorage({
      filePath: longPath,
      contentHash: sha256(longBytes),
      pageCount: 1,
    })
    const longResult = await readPdfContext({
      storage: longStorage.storage,
      authorizedDocumentId: 'doc-1',
      page: 1,
      radius: 0,
      workerUrl,
    })
    expect(longResult.status).toBe('ok')
    expect(longResult.truncated).toBe(true)
    expect(longResult.text).toContain('内容已截断')
    expect(longResult.text.length).toBeLessThanOrEqual(4_000)
    expect(longResult.pages).toHaveLength(1)
    expect(longResult.pages[0]!.truncated).toBe(true)
    expect(longResult.pages[0]!.text.length).toBeLessThan(4_000)
    expect(longResult.pages[0]!.text).toContain('内容已截断')
    expect(longResult.text).toContain(longResult.pages[0]!.text)
    expect(JSON.stringify(longResult.pages)).not.toContain('gradient '.repeat(700))

    const smallCap = await readPdfContext({
      storage: longStorage.storage,
      authorizedDocumentId: 'doc-1',
      page: 1,
      radius: 0,
      maxChars: 300,
      workerUrl,
    })
    expect(smallCap.truncated).toBe(true)
    expect(smallCap.text.length).toBeLessThanOrEqual(300)
    expect(smallCap.pages[0]!.truncated).toBe(true)
  }, 30_000)

  it('prioritizes the target page budget and keeps text, pages, citations and details consistent', async () => {
    const dir = await workspace()
    const makePage = (marker: string) =>
      [
        `${marker} target page marker`,
        ...Array.from({ length: 60 }, () => Array.from({ length: 10 }, () => marker).join(' ')),
      ].join('\n')
    const bytes = buildTextPdf([
      makePage('aaa'),
      makePage('TARGETTARGET'),
      makePage('zzz'),
    ])
    const filePath = join(dir, 'multi-long.pdf')
    await writeFile(filePath, bytes)
    const { storage } = makeStorage({
      filePath,
      contentHash: sha256(bytes),
      pageCount: 3,
    })
    const { events, emit } = collectEvents()
    const tools = createAgentTools({
      request: baseRequest({ currentPage: 2 }),
      storage,
      emit,
      pdf: { workerUrl },
    })
    const result = await tools.read_document_context.execute('call-long', { page: 2, radius: 1 })
    const details = result.details
    expect(details.status).toBe('ok')
    expect(details.truncated).toBe(true)
    const byPage = new Map(details.pages.map((page) => [page.page, page]))
    expect(byPage.get(2)?.text).toContain('TARGETTARGET')
    expect(byPage.get(2)?.truncated).toBe(true)
    expect(byPage.get(1)?.truncated).toBe(true)
    expect(byPage.get(3)?.truncated).toBe(true)
    const totalPageChars = details.pages.reduce((sum, page) => sum + page.text.length, 0)
    expect(totalPageChars).toBeLessThanOrEqual(4_000)
    expect(details.pages.find((page) => page.page === 2)!.text.length).toBeGreaterThan(
      details.pages.find((page) => page.page === 1)!.text.length,
    )
    expect(details.pages.find((page) => page.page === 2)!.text.length).toBeGreaterThan(
      details.pages.find((page) => page.page === 3)!.text.length,
    )
    const text = contentText(result)
    expect(text).toEqual(details.text)
    expect(text).toContain('TARGETTARGET')
    expect(text).toContain(byPage.get(1)!.text.slice(0, 20))
    expect(text.length).toBeLessThanOrEqual(4_000)
    // Details must never retain untrimmed 4k+ raw page bodies.
    expect(JSON.stringify(details)).not.toContain('aaa '.repeat(700))
    expect(JSON.stringify(details)).not.toContain('zzz '.repeat(700))
    const citations = events.filter((event) => event.type === 'citation.added')
    const citedPages = citations.map((event) =>
      event.type === 'citation.added' ? event.citation.anchor.page : -1,
    )
    expect(citedPages).toEqual(
      details.pages.filter((page) => page.text.length > 0).map((page) => page.page),
    )
    for (const citation of citations) {
      if (citation.type !== 'citation.added') continue
      const page = byPage.get(citation.citation.anchor.page)!
      expect(citation.citation.anchor.exactQuote.length).toBeGreaterThan(0)
      expect(page.text.replace(/\s+/g, ' ')).toContain(
        citation.citation.anchor.exactQuote.replace(/…$/, '').slice(0, 40),
      )
    }
  }, 30_000)

  it('calls loadingTask.destroy() exactly once and never relies on document.destroy()', async () => {
    const dir = await workspace()
    const bytes = buildTextPdf(['Fake pdfjs page'])
    const filePath = join(dir, 'fake.pdf')
    await writeFile(filePath, bytes)
    const cleanup = vi.fn()
    const destroy = vi.fn(async () => {})
    const document = {
      numPages: 1,
      getPage: vi.fn(async () => ({
        getTextContent: async () => ({ items: [{ str: 'Fake pdfjs page' }] }),
        cleanup,
      })),
    }
    const getDocument = vi.fn(() => ({
      promise: Promise.resolve(document),
      destroy,
    }))
    const fakePdfjs = {
      GlobalWorkerOptions: { workerSrc: '' },
      getDocument,
    } as unknown as PdfjsLike
    const response = await extractPdfText(
      {
        type: 'extract',
        id: 7,
        filePath,
        expectedHash: sha256(bytes),
        pages: [1],
        targetPage: 1,
        maxChars: 1_000,
        cMapUrl: 'cmaps/',
        standardFontDataUrl: 'fonts/',
        workerSrc: 'worker.mjs',
      },
      { loadPdfjs: async () => fakePdfjs },
    )
    expect(response).toMatchObject({
      type: 'result',
      id: 7,
      ok: true,
      pageCount: 1,
      pages: [{ page: 1, text: 'Fake pdfjs page', truncated: false }],
    })
    expect(cleanup).toHaveBeenCalledOnce()
    expect(destroy).toHaveBeenCalledOnce()
    expect('destroy' in document).toBe(false)
  })

  it('honors AbortSignal before and during worker execution', async () => {
    const dir = await workspace()
    const bytes = buildTextPdf(['Abortable page'])
    const filePath = join(dir, 'abort.pdf')
    await writeFile(filePath, bytes)
    const { storage } = makeStorage({ filePath, contentHash: sha256(bytes), pageCount: 1 })
    const aborted = new AbortController()
    aborted.abort()
    await expect(
      readPdfContext({
        storage,
        authorizedDocumentId: 'doc-1',
        page: 1,
        signal: aborted.signal,
        workerUrl,
      }),
    ).rejects.toMatchObject({ name: 'AbortError' })

    const stallPath = join(dir, 'stall-worker.mjs')
    await writeFile(
      stallPath,
      `import { parentPort } from 'node:worker_threads';\nparentPort?.on('message', () => {});\n`,
    )
    const controller = new AbortController()
    const started = Date.now()
    const pending = readPdfContext({
      storage,
      authorizedDocumentId: 'doc-1',
      page: 1,
      timeoutMs: 10_000,
      signal: controller.signal,
      workerUrl: pathToFileURL(stallPath),
    })
    setTimeout(() => controller.abort(), 30)
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
    expect(Date.now() - started).toBeLessThan(2_000)
  }, 20_000)

  it('rejects documents whose stored path traverses a symlink or directory junction', async () => {
    const dir = await workspace()
    const realDir = join(dir, 'real')
    const linkDir = join(dir, 'junction')
    const bytes = buildTextPdf(['Sensitive content'])
    const realPath = join(realDir, 'doc.pdf')
    await mkdir(realDir, { recursive: true })
    await writeFile(realPath, bytes)
    await symlink(realDir, linkDir, process.platform === 'win32' ? 'junction' : 'dir')
    const linkedPath = join(linkDir, 'doc.pdf')
    const storage = makeStorage({
      filePath: linkedPath,
      contentHash: sha256(bytes),
      pageCount: 1,
    })
    const result = await readPdfContext({
      storage: storage.storage,
      authorizedDocumentId: 'doc-1',
      page: 1,
      workerUrl,
    })
    expect(result.status).toBe('invalid')
    expect(result.text).toBe('')
    expect(result.message).toContain('路径不安全')
  }, 20_000)

  it('returns a structured timeout error without crashing when the worker stalls', async () => {
    const dir = await workspace()
    const bytes = buildTextPdf(['Slow page'])
    const filePath = join(dir, 'slow.pdf')
    await writeFile(filePath, bytes)
    const { storage } = makeStorage({ filePath, contentHash: sha256(bytes), pageCount: 1 })
    const result = await readPdfContext({
      storage,
      authorizedDocumentId: 'doc-1',
      page: 1,
      timeoutMs: 1,
      workerUrl,
    })
    expect(result.status).toBe('timeout')
    expect(result.message).toContain('超时')
  }, 20_000)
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
