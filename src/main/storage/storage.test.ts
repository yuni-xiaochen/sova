import { createHash } from 'node:crypto'
import { copyFile, mkdir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { describe, expect, it, vi } from 'vitest'
import { openSettings } from '../ipc/settings.ts'
import { RequestError } from '../ipc/result.ts'
import { openDatabase } from './migrations.ts'
import { inspectPdf } from './pdf-inspect.ts'
import { createStorageSecretStore } from './secrets.ts'
import {
  createClient,
  createRepository,
  expectCode,
  fakeCipher,
  workspace,
  writePdf,
} from './test-harness.ts'

describe('schema migrations and database pragmas', () => {
  it('configures WAL, foreign keys, busy timeout and creates all schema objects', async () => {
    const dir = await workspace()
    const dbPath = join(dir, 'sova.db')
    const db = openDatabase(dbPath)
    try {
      expect(db.pragma('journal_mode', { simple: true })).toBe('wal')
      expect(db.pragma('foreign_keys', { simple: true })).toBe(1)
      expect(db.pragma('busy_timeout', { simple: true })).toBe(5000)
      expect(db.pragma('user_version', { simple: true })).toBe(7)

      const rows = db
        .prepare<unknown[], { version: number; name: string; applied_at: string }>(
          'SELECT version, name, applied_at FROM schema_migrations',
        )
        .all()
      expect(rows).toHaveLength(7)
      expect(rows[6]).toMatchObject({ version: 7, name: 'portfolio' })
      expect(rows[5]).toMatchObject({ version: 6, name: 'card_dates' })
      expect(rows[4]).toMatchObject({ version: 5, name: 'personal_spaces' })
      expect(rows[3]).toMatchObject({ version: 4, name: 'highlight_rects' })
      expect(rows[0]).toMatchObject({ version: 1, name: 'initial_storage' })
      expect(rows[1]).toMatchObject({ version: 2, name: 'pending_secret_commits' })
      expect(rows[2]).toMatchObject({ version: 3, name: 'pending_secret_commit_ids' })
      expect(rows.every((row) => Number.isFinite(Date.parse(row.applied_at)))).toBe(true)

      const tables = db
        .prepare<unknown[], { name: string }>(
          "SELECT name FROM sqlite_master WHERE type = 'table'",
        )
        .all()
        .map((row) => row.name)
      for (const table of [
        'spaces',
        'documents',
        'highlights',
        'cards',
        'card_tags',
        'card_relations',
        'provider_secrets',
        'pending_secret_commits',
        'cards_fts',
        'schema_migrations',
      ]) {
        expect(tables).toContain(table)
      }

      const triggers = db
        .prepare<unknown[], { name: string }>(
          "SELECT name FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'cards'",
        )
        .all()
        .map((row) => row.name)
      expect(triggers.sort()).toEqual(['cards_fts_delete', 'cards_fts_insert', 'cards_fts_update'])

      const ftsSql = db
        .prepare<unknown[], { sql: string }>(
          "SELECT sql FROM sqlite_master WHERE name = 'cards_fts'",
        )
        .get()!.sql
      expect(ftsSql).toContain("tokenize='trigram'")

      const uniqueIndexes = db
        .prepare<unknown[], { name: string; unique: number }>('PRAGMA index_list(documents)')
        .all()
      expect(uniqueIndexes.some((index) => index.unique === 1)).toBe(true)
      const indexedColumns = uniqueIndexes
        .filter((index) => index.unique === 1)
        .flatMap((index) =>
          db
            .prepare<unknown[], { name: string }>(`PRAGMA index_info('${index.name}')`)
            .all()
            .map((column) => column.name),
        )
      expect(indexedColumns).toContain('content_hash')
    } finally {
      db.close()
    }

    const reopened = openDatabase(dbPath)
    expect(reopened.pragma('user_version', { simple: true })).toBe(7)
    expect(
      reopened.prepare('SELECT COUNT(*) AS count FROM schema_migrations').get(),
    ).toEqual({ count: 7 })
    reopened.close()
  })

  it('sanitizes errors after the repository is closed without leaking paths', async () => {
    const dir = await workspace()
    const repository = createRepository(dir)
    repository.close()
    repository.close()
    await expectCode(
      () => repository.listSpaces(),
      'STORAGE_ERROR',
    )
    try {
      repository.listSpaces()
    } catch (error) {
      expect((error as Error).message).not.toContain(dir)
      expect((error as Error).message).not.toContain('sova.db')
    }
  })
})

describe('repository spaces, documents and PDF inspection', () => {
  it('supports spaces CRUD and cascades document/highlight cleanup on delete', async () => {
    const dir = await workspace()
    const repository = createRepository(dir)
    const { path: pdfPath } = await writePdf(dir, 'linear.pdf', 3)
    const canonicalPdfPath = await realpath(pdfPath)

    expect(repository.listSpaces()).toEqual([])
    await expectCode(() => repository.createSpace({ name: '  ', category: 'course' }), 'INVALID_INPUT')
    await expectCode(
      () => repository.createSpace({ name: 'x', category: 'bad' as never }),
      'INVALID_INPUT',
    )

    const space = repository.createSpace({
      name: ' 线性代数 ',
      category: 'course',
      semester: ' 2026 秋 ',
    })
    expect(space).toMatchObject({
      name: '线性代数',
      category: 'course',
      semester: '2026 秋',
    })
    const other = repository.createSpace({ name: '科研', category: 'research' })
    expect('semester' in other).toBe(false)
    expect(repository.listSpaces().map((item) => item.id)).toEqual([space.id, other.id])

    const imported = await repository.importPdf({
      spaceId: space.id,
      filePath: pdfPath,
      title: ' 讲义 ',
      tags: ['数学', '数学', ' 复习 '],
    })
    expect(imported.duplicated).toBe(false)
    expect(imported.document).toMatchObject({
      spaceId: space.id,
      title: '讲义',
      kind: 'pdf',
      filePath: canonicalPdfPath,
      pageCount: 3,
      lastReadPage: 1,
      tags: ['数学', '复习'],
    })
    const card = repository.createCard({
      title: '来源卡',
      body: '内容',
      source: {
        documentId: imported.document.id,
        documentTitle: imported.document.title,
        page: 2,
      },
    })
    repository.createHighlight({
      anchor: { documentId: imported.document.id, page: 2, exactQuote: '原文' },
      color: 'yellow',
    })

    await expectCode(
      () => repository.deleteSpace({ spaceId: space.id }),
      'CONFLICT',
    )
    await expectCode(
      () => repository.deleteSpace({ spaceId: space.id, cascadeDocuments: false }),
      'CONFLICT',
    )
    await expectCode(() => repository.deleteSpace({ spaceId: 'missing' }), 'NOT_FOUND')
    expect(repository.listDocuments({ spaceId: space.id })).toHaveLength(1)

    expect(repository.deleteSpace({ spaceId: space.id, cascadeDocuments: true })).toEqual({
      deletedId: space.id,
      deletedDocumentIds: [imported.document.id],
    })
    expect(repository.listSpaces().map((item) => item.id)).toEqual([other.id])
    expect(repository.listDocuments({})).toEqual([])
    expect(repository.listHighlightsByDocument({ documentId: imported.document.id })).toEqual([])
    expect(repository.listCards({})[0]!.source).toBeUndefined()
    expect(card.source).toBeDefined()
  })

  it('validates PDFs, computes streaming SHA-256, normalizes paths and deduplicates globally', async () => {
    const dir = await workspace()
    const repository = createRepository(dir)
    const spaceA = repository.createSpace({ name: 'A', category: 'course' })
    const spaceB = repository.createSpace({ name: 'B', category: 'research' })
    const nested = join(dir, 'nested')
    await mkdir(nested)
    const { path: pdfPath, bytes } = await writePdf(dir, '论文.PDF', 4, 'hash-test')
    const canonicalPdfPath = await realpath(pdfPath)
    const manifestPath = join(dir, 'gone.pdf')
    const emptyPath = join(dir, 'empty.pdf')
    const invalidPath = join(dir, 'invalid.pdf')
    await writeFile(emptyPath, '')
    await writeFile(invalidPath, 'not a pdf')

    const expectedHash = createHash('sha256').update(bytes).digest('hex')
    const inspected = await inspectPdf(pdfPath)
    expect(inspected).toEqual({
      filePath: canonicalPdfPath,
      contentHash: expectedHash,
      pageCount: 4,
      title: '论文',
    })
    const pageTreeOnly = join(dir, 'count-only.pdf')
    await writeFile(pageTreeOnly, '%PDF-1.4\n1 0 obj\n<< /Type /Pages /Count 5 >>\nendobj\n%%EOF\n')
    expect((await inspectPdf(pageTreeOnly)).pageCount).toBe(5)
    const minimal = join(dir, 'minimal.pdf')
    await writeFile(minimal, '%PDF-1.4\n%%EOF\n')
    expect((await inspectPdf(minimal)).pageCount).toBe(1)

    await expectCode(() => inspectPdf(manifestPath), 'NOT_FOUND')
    await expectCode(() => inspectPdf(dir), 'INVALID_INPUT')
    await expectCode(() => inspectPdf(emptyPath), 'INVALID_INPUT')
    await expectCode(() => inspectPdf(invalidPath), 'INVALID_INPUT')

    const relativePath = join(nested, '..', '论文.PDF')
    const first = await repository.importPdf({ spaceId: spaceA.id, filePath: relativePath })
    expect(first.duplicated).toBe(false)
    expect(first.document.filePath).toBe(canonicalPdfPath)
    expect(first.document.contentHash).toBe(expectedHash)
    expect(first.document.title).toBe('论文')
    expect(first.document.pageCount).toBe(4)
    expect(first.document.lastReadPage).toBe(1)

    const again = await repository.importPdf({ spaceId: spaceA.id, filePath: pdfPath, title: '改名' })
    expect(again).toEqual({ document: first.document, duplicated: true })

    const copied = join(dir, 'copy.pdf')
    await copyFile(pdfPath, copied)
    const crossSpace = await repository.importPdf({ spaceId: spaceB.id, filePath: copied })
    expect(crossSpace.duplicated).toBe(true)
    expect(crossSpace.document).toEqual(first.document)
    expect(repository.listDocuments({})).toHaveLength(1)
    expect(repository.listDocuments({ spaceId: spaceB.id })).toEqual([])

    await expectCode(
      () => repository.importPdf({ spaceId: 'missing', filePath: pdfPath }),
      'NOT_FOUND',
    )
    await expectCode(
      () => repository.importPdf({ spaceId: spaceA.id, filePath: manifestPath }),
      'NOT_FOUND',
    )
    await expectCode(
      () => repository.importPdf({ spaceId: spaceA.id, filePath: invalidPath }),
      'INVALID_INPUT',
    )

    const updated = repository.updateDocumentProgress({
      documentId: first.document.id,
      lastReadPage: 3,
    })
    expect(updated.lastReadPage).toBe(3)
    expect(updated.updatedAt >= first.document.updatedAt).toBe(true)
    await expectCode(
      () => repository.updateDocumentProgress({ documentId: first.document.id, lastReadPage: 5 }),
      'INVALID_INPUT',
    )
    await expectCode(
      () => repository.updateDocumentProgress({ documentId: first.document.id, lastReadPage: 0 }),
      'INVALID_INPUT',
    )
    await expectCode(
      () => repository.updateDocumentProgress({ documentId: 'missing', lastReadPage: 1 }),
      'NOT_FOUND',
    )

    expect(repository.deleteDocument({ documentId: first.document.id })).toEqual({
      deletedId: first.document.id,
    })
    await expectCode(() => repository.deleteDocument({ documentId: first.document.id }), 'NOT_FOUND')
  })
})

describe('repository cascades', () => {
  it('clears dependent references when documents, highlights, cards and spaces are deleted', async () => {
    const dir = await workspace()
    const repository = createRepository(dir)
    const space = repository.createSpace({ name: '级联', category: 'course' })
    const { path: pdfPath } = await writePdf(dir, 'cascade.pdf', 3, 'cascade')
    const doc = (await repository.importPdf({ spaceId: space.id, filePath: pdfPath })).document
    const highlight = repository.createHighlight({
      anchor: { documentId: doc.id, page: 1, exactQuote: '原文' },
      color: 'yellow',
    })
    const card = repository.createCard({
      title: '卡片',
      body: '内容',
      source: {
        documentId: doc.id,
        documentTitle: doc.title,
        page: 1,
        quote: '原文',
        highlightId: highlight.id,
      },
    })
    const related = repository.createCard({
      title: '关联卡',
      body: '内容',
      relatedCardIds: [card.id],
    })
    repository.updateHighlight({ highlightId: highlight.id, linkedCardId: card.id })

    repository.deleteHighlight({ highlightId: highlight.id })
    const keptSource = repository.listCards({})[0]!.source
    expect(keptSource).toMatchObject({ documentId: doc.id, page: 1, quote: '原文' })
    expect(keptSource?.highlightId).toBeUndefined()

    repository.deleteCard({ cardId: card.id })
    expect(repository.listCards({}).find((item) => item.id === related.id)!.relatedCardIds).toEqual(
      [],
    )

    await expectCode(() => repository.deleteSpace({ spaceId: space.id }), 'CONFLICT')
    expect(repository.deleteSpace({ spaceId: space.id, cascadeDocuments: true })).toEqual({
      deletedId: space.id,
      deletedDocumentIds: [doc.id],
    })
    expect(repository.listHighlightsByDocument({ documentId: doc.id })).toEqual([])
    expect(repository.listCards({})[0]!.source).toBeUndefined()
  })
})

describe('FTS5 card search', () => {
  it('searches English and short Chinese terms with filters, escaping and trigger sync', async () => {
    const dir = await workspace()
    const repository = createRepository(dir)
    const space = repository.createSpace({ name: '检索', category: 'course' })
    const { path: pdfA } = await writePdf(dir, 'a.pdf', 2, 'search-a')
    const { path: pdfB } = await writePdf(dir, 'b.pdf', 2, 'search-b')
    const docA = (await repository.importPdf({ spaceId: space.id, filePath: pdfA })).document
    const docB = (await repository.importPdf({ spaceId: space.id, filePath: pdfB })).document

    const card1 = repository.createCard({
      title: 'Matrix Factorization',
      body: '矩阵分解与奇异值分解 SVD école',
      tags: ['线性代数', 'AI'],
      source: { documentId: docA.id, documentTitle: docA.title, page: 1 },
    })
    const card2 = repository.createCard({
      title: 'Gradient Descent',
      body: 'gradient descent for optimization with C++ and a:b',
      tags: ['优化'],
      source: { documentId: docA.id, documentTitle: docA.title, page: 2 },
    })
    const card3 = repository.createCard({
      title: 'Eigenvalues',
      body: '特征值与特征向量，矩阵的谱',
      tags: ['线性代数'],
      source: { documentId: docB.id, documentTitle: docB.title, page: 1 },
    })
    const card4 = repository.createCard({
      title: 'Special Symbols',
      body: 'NOT (a AND b) * wildcard "quoted" 100%_test',
      tags: ['符号'],
      source: { documentId: docB.id, documentTitle: docB.title, page: 2 },
    })

    const ids = (query: string, filters: { documentId?: string; tag?: string; limit?: number } = {}) =>
      repository.searchCards({ query, ...filters }).map((result) => result.card.id)

    const english = repository.searchCards({ query: 'Factorization' })
    expect(english.map((result) => result.card.id)).toEqual([card1.id])
    expect(english[0]!.snippet).toBeTruthy()
    expect(english[0]!.snippet).not.toMatch(/<\/?(?:mark|b|strong|span)\b/i)

    expect(repository.searchCards({ query: 'gradient optimization' })[0]?.card.id).toBe(card2.id)
    expect(ids('矩阵')).toEqual([card1.id, card3.id])
    expect(ids('向量')).toEqual([card3.id])
    expect(ids('矩阵', { documentId: docA.id })).toEqual([card1.id])
    expect(ids('矩阵', { tag: '线性代数' })).toEqual([card1.id, card3.id])
    expect(ids('矩阵 向量')).toEqual([card3.id])
    expect(ids('ai')).toEqual([card1.id])
    expect(ids('AI')).toEqual([card1.id])
    expect(ids('矩阵', { limit: 1 })).toHaveLength(1)
    expect(ids('école AI')).toEqual([card1.id])
    expect(ids('ÉCOLE ai')).toEqual([card1.id])

    await expectCode(() => repository.searchCards({ query: 'a\u0000b' }), 'INVALID_INPUT')
    await expectCode(() => repository.searchCards({ query: 'a'.repeat(501) }), 'INVALID_INPUT')
    await expectCode(
      () =>
        repository.searchCards({
          query: Array.from({ length: 33 }, () => 'abc').join(' '),
        }),
      'INVALID_INPUT',
    )
    for (const special of ['C++', 'a:b', 'NOT (', '*', '"', '"""', '"quoted"', 'AND OR NOT', 'title:foo', '100%_', 'a\\b']) {
      expect(() => repository.searchCards({ query: special })).not.toThrow()
    }
    expect(ids('C++')).toEqual([card2.id])
    expect(ids('a:b')).toEqual([card2.id])
    expect(ids('100%_test')).toEqual([card4.id])
    expect(ids('*')).toEqual([card4.id])

    expect(ids('   ')).toEqual([card1.id, card2.id, card3.id, card4.id])
    expect(ids('', { documentId: docB.id })).toEqual([card3.id, card4.id])
    expect(ids('  ', { tag: '线性代数', limit: 1 })).toEqual([card1.id])

    const card1Clean = repository
      .searchCards({ query: '矩阵', documentId: docB.id })
      .map((result) => result.card.id)
    expect(card1Clean).toEqual([card3.id])

    const updated = repository.updateCard({
      cardId: card1.id,
      title: 'Quantum Notes',
      body: 'quantum entanglement in new notes',
      tags: ['物理'],
    })
    expect(updated.title).toBe('Quantum Notes')
    expect(ids('Factorization')).toEqual([])
    expect(ids('矩阵')).toEqual([card3.id])
    expect(ids('quantum')).toEqual([card1.id])
    expect(ids('', { tag: '线性代数' })).toEqual([card3.id])
    expect(ids('', { tag: '物理' })).toEqual([card1.id])

    repository.deleteCard({ cardId: card3.id })
    expect(ids('Eigenvalues')).toEqual([])
    expect(ids('向量')).toEqual([])
    expect(ids('矩阵')).toEqual([])

    const db = new Database(join(dir, 'sova.db'), { readonly: true })
    try {
      expect(db.prepare('SELECT COUNT(*) AS count FROM cards').get()).toEqual({ count: 3 })
      const ftsRows = db
        .prepare("SELECT rowid FROM cards_fts WHERE cards_fts MATCH '\"quantum\"'")
        .all()
      expect(ftsRows).toHaveLength(1)
      const orphan = db
        .prepare("SELECT rowid FROM cards_fts WHERE cards_fts MATCH '\"eigenvalues\"'")
        .all()
      expect(orphan).toEqual([])
    } finally {
      db.close()
    }
  })
})

describe('repository persistence and secrets', () => {
  it('restores spaces, documents, highlights, cards and secrets after close and reopen', async () => {
    const dir = await workspace()
    const repository = createRepository(dir)
    const space = repository.createSpace({ name: '持久化', category: 'course' })
    const { path: pdfPath } = await writePdf(dir, 'persist.pdf', 3)
    const doc = (await repository.importPdf({ spaceId: space.id, filePath: pdfPath })).document
    repository.updateDocumentProgress({ documentId: doc.id, lastReadPage: 2 })
    const highlight = repository.createHighlight({
      anchor: { documentId: doc.id, page: 2, exactQuote: '持久化引用' },
      color: 'indigo',
    })
    const card = repository.createCard({
      title: '持久化卡片',
      body: '重启后仍在',
      tags: ['复习'],
      source: {
        documentId: doc.id,
        documentTitle: doc.title,
        page: 2,
        highlightId: highlight.id,
      },
    })
    repository.updateHighlight({ highlightId: highlight.id, linkedCardId: card.id })
    const encrypted = Buffer.from([1, 2, 3, 4, 250])
    repository.setProviderSecret('deepseek', encrypted)
    repository.close()

    const wal = join(dir, 'sova.db-wal')
    const walInfo = await stat(wal).catch(() => undefined)
    if (walInfo) expect(walInfo.size).toBe(0)

    const reopened = createRepository(dir)
    expect(reopened.listSpaces()).toEqual([space])
    expect(reopened.listDocuments({})).toMatchObject([
      { id: doc.id, lastReadPage: 2, pageCount: 3 },
    ])
    expect(reopened.listHighlightsByDocument({ documentId: doc.id })).toMatchObject([
      { id: highlight.id, linkedCardId: card.id },
    ])
    expect(reopened.listCards({})).toMatchObject([
      { id: card.id, tags: ['复习'], source: { highlightId: highlight.id } },
    ])
    expect(reopened.hasProviderSecret('deepseek')).toBe(true)
    expect(reopened.listProviderSecrets()).toEqual(['deepseek'])
    expect(reopened.getProviderSecret('deepseek')).toEqual(encrypted)
    reopened.deleteProviderSecret('deepseek')
    expect(reopened.getProviderSecret('deepseek')).toBeUndefined()
    expect(reopened.hasProviderSecret('deepseek')).toBe(false)
  })
})

describe('worker RPC storage client', () => {
  it('hosts repository operations in a worker and closes idempotently', async () => {
    const dir = await workspace()
    const client = createClient(dir)
    const space = await client.createSpace({ name: 'Worker', category: 'research' })
    const { path: pdfPath } = await writePdf(dir, 'worker.pdf', 3, 'worker-doc')
    const [imported, spaces] = await Promise.all([
      client.importPdf({ spaceId: space.id, filePath: pdfPath }),
      client.listSpaces(),
    ])
    expect(imported.duplicated).toBe(false)
    expect(imported.document.pageCount).toBe(3)
    expect(spaces.map((item) => item.id)).toEqual([space.id])

    const duplicated = await client.importPdf({ spaceId: space.id, filePath: pdfPath })
    expect(duplicated.duplicated).toBe(true)
    expect(duplicated.document.id).toBe(imported.document.id)

    await client.updateDocumentProgress({ documentId: imported.document.id, lastReadPage: 2 })
    const highlight = await client.createHighlight({
      anchor: { documentId: imported.document.id, page: 2, exactQuote: 'worker quote' },
      color: 'yellow',
    })
    const card = await client.createCard({
      title: 'Worker 卡片',
      body: 'worker 检索内容',
      source: {
        documentId: imported.document.id,
        documentTitle: imported.document.title,
        page: 2,
        highlightId: highlight.id,
      },
    })
    expect((await client.searchCards({ query: 'worker' }))[0]?.card.id).toBe(card.id)
    expect(await client.requirePage({ documentId: imported.document.id, page: 2 })).toBeUndefined()
    await expectCode(
      () => client.requirePage({ documentId: imported.document.id, page: 9 }),
      'INVALID_INPUT',
    )

    const secret = Buffer.from([9, 8, 7])
    await client.setProviderSecret('deepseek', secret)
    expect(await client.hasProviderSecret('deepseek')).toBe(true)
    expect(await client.getProviderSecret('deepseek')).toEqual(secret)
    expect(await client.listProviderSecrets()).toEqual(['deepseek'])

    await expectCode(() => client.createSpace({ name: '', category: 'course' }), 'INVALID_INPUT')
    await expectCode(
      () => client.importPdf({ spaceId: space.id, filePath: join(dir, 'missing.pdf') }),
      'NOT_FOUND',
    )

    await client.close()
    await client.close()
    await expectCode(() => client.listSpaces(), 'STORAGE_ERROR')
  })

  it('reports worker startup failures as sanitized storage errors', async () => {
    const dir = await workspace()
    const directoryPath = join(dir, 'not-a-database')
    await mkdir(directoryPath)
    const client = createClient(dir, directoryPath)
    try {
      await client.listSpaces()
      throw new Error('Expected worker failure')
    } catch (error) {
      expect(error).toBeInstanceOf(RequestError)
      expect((error as RequestError).error.code).toBe('STORAGE_ERROR')
      expect((error as Error).message).not.toContain(dir)
    }
    await rm(directoryPath, { recursive: true, force: true })
    expect(await client.listSpaces()).toEqual([])
    expect((await client.createSpace({ name: '恢复', category: 'course' })).name).toBe('恢复')
    await client.close()
  })
})

describe('provider secrets with safeStorage-style cipher and settings', () => {
  it('encrypts API keys in SQLite, derives hasApiKey, persists and clears atomically', async () => {
    const dir = await workspace()
    const client = createClient(dir)
    const cipher = fakeCipher(true)
    const applyTheme = vi.fn()
    const settings = await openSettings(dir, applyTheme, {
      cipher,
      secrets: createStorageSecretStore(client),
    })
    const file = join(dir, 'settings.json')

    const updated = await settings.update({
      theme: 'dark',
      providers: {
        deepseek: { apiKey: 'sk-secret-value', model: 'deepseek-chat', baseUrl: 'https://api' },
      },
    })
    expect(updated.theme).toBe('dark')
    expect(updated.providers.deepseek).toMatchObject({
      model: 'deepseek-chat',
      baseUrl: 'https://api',
      hasApiKey: true,
    })
    expect('apiKey' in updated.providers.deepseek).toBe(false)
    expect(applyTheme).toHaveBeenCalledWith('dark')
    expect(await settings.getProviderApiKey('deepseek')).toBe('sk-secret-value')
    expect(await settings.getProviderApiKey('openai-compatible')).toBeUndefined()

    const disk = await readFile(file, 'utf8')
    expect(disk).not.toContain('sk-secret-value')
    expect(disk).not.toContain('"apiKey"')
    expect(JSON.parse(disk)).toMatchObject({
      theme: 'dark',
      providers: { deepseek: { model: 'deepseek-chat', baseUrl: 'https://api' } },
    })
    const encrypted = await client.getProviderSecret('deepseek')
    expect(encrypted).toBeInstanceOf(Buffer)
    expect(encrypted!.equals(Buffer.from('sk-secret-value', 'utf8'))).toBe(false)
    expect(cipher.decryptString(encrypted!)).toBe('sk-secret-value')

    const raw = new Database(join(dir, 'sova.db'), { readonly: true })
    try {
      const row = raw
        .prepare<unknown[], { encrypted_key: Buffer }>(
          'SELECT encrypted_key FROM provider_secrets WHERE provider_id = ?',
        )
        .get('deepseek')
      expect(row?.encrypted_key).toEqual(encrypted)
    } finally {
      raw.close()
    }

    const reopened = await openSettings(dir, undefined, {
      cipher,
      secrets: createStorageSecretStore(client),
    })
    expect((await reopened.get()).providers.deepseek.hasApiKey).toBe(true)
    expect(await reopened.getProviderApiKey('deepseek')).toBe('sk-secret-value')

    const beforeReject = await settings.get()
    const diskBefore = await readFile(file, 'utf8')
    for (const apiKey of ['', '   ', '\t\n']) {
      expect(
        await settings
          .update({
            theme: 'light',
            providers: {
              'openai-compatible': { apiKey: 'sk-new-key', model: 'gpt' },
              deepseek: { apiKey, model: 'changed' },
            },
          })
          .catch((error) => error),
      ).toMatchObject({ error: { code: 'INVALID_INPUT' } })
    }
    expect(await settings.get()).toEqual(beforeReject)
    expect(await readFile(file, 'utf8')).toBe(diskBefore)
    expect(await settings.getProviderApiKey('openai-compatible')).toBeUndefined()
    expect(await client.listProviderSecrets()).toEqual(['deepseek'])

    const unavailable = await openSettings(dir, applyTheme, {
      cipher: { ...cipher, isAvailable: () => false },
      secrets: createStorageSecretStore(client),
    })
    applyTheme.mockClear()
    await expectCode(
      () =>
        unavailable.update({
          theme: 'light',
          providers: {
            'openai-compatible': { apiKey: 'sk-blocked', model: 'gpt' },
            deepseek: { model: 'changed-again' },
          },
        }),
      'STORAGE_ERROR',
    )
    expect(await unavailable.get()).toEqual(beforeReject)
    expect(await readFile(file, 'utf8')).toBe(diskBefore)
    expect(await client.listProviderSecrets()).toEqual(['deepseek'])
    expect(applyTheme).not.toHaveBeenCalled()

    const cleared = await settings.update({ providers: { deepseek: { apiKey: null } } })
    expect(cleared.providers.deepseek.hasApiKey).toBe(false)
    expect(await settings.getProviderApiKey('deepseek')).toBeUndefined()
    expect(await client.hasProviderSecret('deepseek')).toBe(false)
    expect(await readFile(file, 'utf8')).not.toContain('sk-secret-value')
    const clearedUnavailable = await unavailable.update({
      providers: { deepseek: { apiKey: null } },
    })
    expect(clearedUnavailable.providers.deepseek.hasApiKey).toBe(false)

    expect(
      await settings
        .update({ providers: { deepseek: { apiKey: 'sk-encrypt-fail' } } })
        .then(() => 'ok'),
    ).toBe('ok')
    const beforeFailing = await settings.get()
    const diskBeforeFailing = await readFile(file, 'utf8')
    const failing = await openSettings(dir, undefined, {
      cipher: {
        ...cipher,
        encryptString: () => {
          throw new Error('keychain failure')
        },
      },
      secrets: createStorageSecretStore(client),
    })
    await expectCode(
      () => failing.update({ providers: { 'openai-compatible': { apiKey: 'sk-2' } } }),
      'STORAGE_ERROR',
    )
    expect(await client.hasProviderSecret('openai-compatible')).toBe(false)
    expect(await failing.get()).toEqual(beforeFailing)
    expect(await readFile(file, 'utf8')).toBe(diskBeforeFailing)
  })
})
