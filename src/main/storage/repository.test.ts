import { writeFile } from 'node:fs/promises'
import Database from 'better-sqlite3'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { PdfPageScanner } from './pdf-scan.ts'
import { inspectPdf } from './pdf-inspect.ts'
import { createRepository, expectCode, workspace, writePdf } from './test-harness.ts'

describe('repository highlights, cards and cascades', () => {
  it('enforces references and cleans up cross-entity state atomically', async () => {
    const dir = await workspace()
    const repository = createRepository(dir)
    const space = repository.createSpace({ name: '数学', category: 'course' })
    const { path: pdfA } = await writePdf(dir, 'a.pdf', 5, 'doc-a')
    const { path: pdfB } = await writePdf(dir, 'b.pdf', 3, 'doc-b')
    const docA = (await repository.importPdf({ spaceId: space.id, filePath: pdfA })).document
    const docB = (await repository.importPdf({ spaceId: space.id, filePath: pdfB })).document

    await expectCode(
      () =>
        repository.createHighlight({
          anchor: { documentId: 'missing', page: 1, exactQuote: 'x' },
          color: 'green',
        }),
      'NOT_FOUND',
    )
    await expectCode(
      () =>
        repository.createHighlight({
          anchor: { documentId: docA.id, page: 6, exactQuote: 'x' },
          color: 'green',
        }),
      'INVALID_INPUT',
    )

    const highlightA = repository.createHighlight({
      anchor: {
        documentId: docA.id,
        page: 2,
        exactQuote: '关键句',
        prefix: '前文',
        suffix: '后文',
        startOffset: 10,
        endOffset: 13,
      },
      color: 'green',
      note: '备注',
    })
    expect(highlightA).toMatchObject({
      anchor: {
        documentId: docA.id,
        page: 2,
        exactQuote: '关键句',
        prefix: '前文',
        suffix: '后文',
        startOffset: 10,
        endOffset: 13,
      },
      color: 'green',
      note: '备注',
    })
    const highlightB = repository.createHighlight({
      anchor: { documentId: docB.id, page: 1, exactQuote: '另一句' },
      color: 'rose',
    })

    await expectCode(
      () =>
        repository.createHighlight({
          anchor: { documentId: docA.id, page: 1, exactQuote: 'x' },
          color: 'blue' as never,
        }),
      'INVALID_INPUT',
    )
    await expectCode(
      () =>
        repository.createHighlight({
          anchor: { documentId: docA.id, page: 1, exactQuote: 'x' },
          color: 'yellow',
          linkedCardId: 'missing',
        }),
      'NOT_FOUND',
    )

    const cardA = repository.createCard({
      title: '卡片 A',
      body: '内容 A',
      tags: ['重点', '重点', ' 数学 '],
      source: {
        documentId: docA.id,
        documentTitle: docA.title,
        page: 2,
        quote: '关键句',
        highlightId: highlightA.id,
      },
    })
    expect(cardA.tags).toEqual(['重点', '数学'])

    await expectCode(
      () =>
        repository.createCard({
          title: '坏来源',
          body: 'x',
          source: { documentId: 'missing', documentTitle: 'x', page: 1 },
        }),
      'NOT_FOUND',
    )
    await expectCode(
      () =>
        repository.createCard({
          title: '越界',
          body: 'x',
          source: { documentId: docA.id, documentTitle: docA.title, page: 99 },
        }),
      'INVALID_INPUT',
    )
    await expectCode(
      () =>
        repository.createCard({
          title: '跨文档高亮',
          body: 'x',
          source: {
            documentId: docA.id,
            documentTitle: docA.title,
            page: 1,
            highlightId: highlightB.id,
          },
        }),
      'INVALID_INPUT',
    )
    await expectCode(
      () =>
        repository.createCard({
          title: '跨页高亮',
          body: 'x',
          source: {
            documentId: docA.id,
            documentTitle: docA.title,
            page: 1,
            highlightId: highlightA.id,
          },
        }),
      'INVALID_INPUT',
    )
    await expectCode(
      () =>
        repository.createCard({
          title: '缺高亮',
          body: 'x',
          source: {
            documentId: docA.id,
            documentTitle: docA.title,
            page: 1,
            highlightId: 'missing',
          },
        }),
      'NOT_FOUND',
    )
    await expectCode(
      () => repository.createCard({ title: 'x', body: 'y', relatedCardIds: ['missing'] }),
      'NOT_FOUND',
    )

    const cardB = repository.createCard({
      title: '卡片 B',
      body: '内容 B',
      relatedCardIds: [cardA.id, cardA.id],
    })
    expect(cardB.relatedCardIds).toEqual([cardA.id])
    const cardC = repository.createCard({
      title: '卡片 C',
      body: '内容 C',
      relatedCardIds: [cardA.id, cardB.id],
    })

    const linked = repository.updateHighlight({ highlightId: highlightA.id, linkedCardId: cardA.id })
    expect(linked.linkedCardId).toBe(cardA.id)
    const updatedNote = repository.updateHighlight({ highlightId: highlightA.id, note: null })
    expect(updatedNote.note).toBeUndefined()
    await expectCode(
      () => repository.updateHighlight({ highlightId: highlightA.id, linkedCardId: 'missing' }),
      'NOT_FOUND',
    )
    await expectCode(
      () => repository.updateHighlight({ highlightId: 'missing', note: 'x' }),
      'NOT_FOUND',
    )

    const selfRelated = repository.updateCard({
      cardId: cardB.id,
      relatedCardIds: [cardB.id, cardA.id, cardA.id],
    })
    expect(selfRelated.relatedCardIds).toEqual([cardA.id])
    await expectCode(
      () => repository.updateCard({ cardId: cardB.id, relatedCardIds: ['missing'] }),
      'NOT_FOUND',
    )
    await expectCode(() => repository.updateCard({ cardId: 'missing', title: 'x' }), 'NOT_FOUND')

    expect(repository.listCards({ documentId: docA.id }).map((card) => card.id)).toEqual([cardA.id])
    expect(repository.listCards({ tag: '数学' }).map((card) => card.id)).toEqual([cardA.id])

    repository.deleteHighlight({ highlightId: highlightA.id })
    const afterHighlightDelete = repository.listCards({})
    const cardARow = afterHighlightDelete.find((card) => card.id === cardA.id)!
    expect(cardARow.source).toEqual({
      documentId: docA.id,
      documentTitle: docA.title,
      page: 2,
      quote: '关键句',
    })
    expect('highlightId' in cardARow.source!).toBe(false)

    const highlightC = repository.createHighlight({
      anchor: { documentId: docA.id, page: 1, exactQuote: '关联到卡片' },
      color: 'indigo',
      linkedCardId: cardA.id,
    })
    expect(highlightC.linkedCardId).toBe(cardA.id)

    repository.deleteCard({ cardId: cardA.id })
    expect(repository.listCards({}).map((card) => card.id)).toEqual([cardB.id, cardC.id])
    expect(repository.listCards({}).find((card) => card.id === cardB.id)!.relatedCardIds).toEqual(
      [],
    )
    expect(repository.listCards({}).find((card) => card.id === cardC.id)!.relatedCardIds).toEqual([
      cardB.id,
    ])
    expect(
      repository
        .listHighlightsByDocument({ documentId: docA.id })
        .find((highlight) => highlight.id === highlightC.id)!.linkedCardId,
    ).toBeUndefined()

    repository.createHighlight({
      anchor: { documentId: docA.id, page: 1, exactQuote: '文档删除后清空' },
      color: 'yellow',
    })
    repository.updateCard({
      cardId: cardC.id,
      source: {
        documentId: docA.id,
        documentTitle: docA.title,
        page: 1,
      },
    })
    repository.deleteDocument({ documentId: docA.id })
    expect(repository.listHighlightsByDocument({ documentId: docA.id })).toEqual([])
    expect(repository.listCards({}).find((card) => card.id === cardC.id)!.source).toBeUndefined()
    expect(repository.listCards({}).find((card) => card.id === cardB.id)!.source).toBeUndefined()
    expect(repository.listDocuments({}).map((document) => document.id)).toEqual([docB.id])
  })
})

describe('PDF import consistency and streaming boundaries', () => {
  it('revalidates the space when it is deleted during hashing', async () => {
    const dir = await workspace()
    const repository = createRepository(dir)
    const space = repository.createSpace({ name: '临时', category: 'course' })
    const { path: pdfPath } = await writePdf(dir, 'race.pdf', 2, 'race-space')
    const pending = repository.importPdf({ spaceId: space.id, filePath: pdfPath })
    repository.deleteSpace({ spaceId: space.id })
    await expectCode(() => pending, 'NOT_FOUND')
    expect(repository.listDocuments({})).toEqual([])
  })

  it('stores only one document for concurrent imports of the same content', async () => {
    const dir = await workspace()
    const repository = createRepository(dir)
    const spaceA = repository.createSpace({ name: 'A', category: 'course' })
    const spaceB = repository.createSpace({ name: 'B', category: 'research' })
    const { path: pdfPath } = await writePdf(dir, 'same.pdf', 3, 'same-content')
    const [first, second] = await Promise.all([
      repository.importPdf({ spaceId: spaceA.id, filePath: pdfPath }),
      repository.importPdf({ spaceId: spaceB.id, filePath: pdfPath }),
    ])
    expect([first.duplicated, second.duplicated].sort()).toEqual([false, true])
    expect(first.document.id).toBe(second.document.id)
    expect(repository.listDocuments({})).toHaveLength(1)
  })

  it('never miscounts a /Type /Pages dictionary split across a 64 KiB chunk boundary', async () => {
    const dir = await workspace()
    const boundary = 64 * 1024
    const header = '%PDF-1.4\n%'
    const marker = '/Type /Page'
    const firstChunk =
      header + 'A'.repeat(boundary - header.length - marker.length) + marker
    expect(Buffer.byteLength(firstChunk, 'latin1')).toBe(boundary)
    const splitTree = join(dir, 'split-pages.pdf')
    await writeFile(
      splitTree,
      Buffer.concat([
        Buffer.from(firstChunk, 'latin1'),
        Buffer.from('s /Count 2 >>\n%%EOF\n', 'latin1'),
      ]),
    )
    expect((await inspectPdf(splitTree)).pageCount).toBe(2)

    const pageHeader = '%PDF-1.4\n1 0 obj\n<< /Type /Pages /Count 5 >>\nendobj\n%'
    const pageMarker = '/Type /Page'
    const splitPageChunk =
      pageHeader + 'B'.repeat(boundary - pageHeader.length - pageMarker.length) + pageMarker
    expect(Buffer.byteLength(splitPageChunk, 'latin1')).toBe(boundary)
    const splitPage = join(dir, 'split-page.pdf')
    await writeFile(
      splitPage,
      Buffer.concat([
        Buffer.from(splitPageChunk, 'latin1'),
        Buffer.from(' /Parent 2 0 R\n%%EOF\n', 'latin1'),
      ]),
    )
    expect((await inspectPdf(splitPage)).pageCount).toBe(1)
  })

  it('handles arbitrarily long whitespace between /Type and /Page across chunks', async () => {
    const dir = await workspace()
    const boundary = 64 * 1024
    const header = '%PDF-1.4\n'
    const first =
      header + 'X'.repeat(boundary - header.length - 50) + '/Type'
    const content =
      first +
      ' '.repeat(3000) +
      '/Page\n' +
      '/Type' +
      ' '.repeat(2500) +
      '/Page>\n%%EOF\n'
    const longPage = join(dir, 'long-whitespace.pdf')
    await writeFile(longPage, Buffer.from(content, 'latin1'))
    expect((await inspectPdf(longPage)).pageCount).toBe(2)

    const longTree = join(dir, 'long-tree-whitespace.pdf')
    await writeFile(
      longTree,
      Buffer.from('%PDF-1.4\n/Type' + ' '.repeat(4096) + '/Pages /Count 7 >>\n%%EOF\n', 'latin1'),
    )
    expect((await inspectPdf(longTree)).pageCount).toBe(7)
  })

  it('handles /Count probes with 507/508/512/4096-byte whitespace gaps and preserves page progress', async () => {
    const dir = await workspace()
    const repository = createRepository(dir)
    const space = repository.createSpace({ name: '探测', category: 'course' })
    for (const gap of [507, 508, 512, 4096]) {
      const text = `%PDF-1.4\n1 0 obj\n<< /Type /Pages /Kids []${' '.repeat(gap)}/Count 7 >>\nendobj\n%%EOF\n`
      const file = join(dir, `gap-${gap}.pdf`)
      await writeFile(file, Buffer.from(text, 'latin1'))
      expect((await inspectPdf(file)).pageCount, `gap ${gap}`).toBe(7)
      const scanner = new PdfPageScanner()
      for (const char of text) scanner.feed(char)
      scanner.end()
      expect(scanner.pageTreeCount, `byte-by-byte ${gap}`).toBe(7)
    }

    const boundary = 64 * 1024
    const pageToken = '/Type /Pages'
    const prefix = '%PDF-1.4\n%'
    const fillerLength = boundary - 20 - pageToken.length - prefix.length
    const crossChunk =
      prefix +
      'A'.repeat(fillerLength) +
      pageToken +
      ' '.repeat(20) +
      ' '.repeat(4076) +
      '/Count 7 >>\n%%EOF\n'
    const crossFile = join(dir, 'cross-chunk-count.pdf')
    await writeFile(crossFile, Buffer.from(crossChunk, 'latin1'))
    expect((await inspectPdf(crossFile)).pageCount).toBe(7)

    const imported = await repository.importPdf({ spaceId: space.id, filePath: crossFile })
    expect(imported.document.pageCount).toBe(7)
    expect(
      repository.updateDocumentProgress({ documentId: imported.document.id, lastReadPage: 2 })
        .lastReadPage,
    ).toBe(2)

    const exactBudget = `%PDF-1.4\n/Type /Pages ${'A'.repeat(4096)}/Count 7 >>\n%%EOF\n`
    const budgetFile = join(dir, 'budget-4096.pdf')
    await writeFile(budgetFile, Buffer.from(exactBudget, 'latin1'))
    expect((await inspectPdf(budgetFile)).pageCount).toBe(7)
    const overBudget = `%PDF-1.4\n/Type /Pages ${'A'.repeat(4097)}/Count 7 >>\n%%EOF\n`
    const overFile = join(dir, 'budget-4097.pdf')
    await writeFile(overFile, Buffer.from(overBudget, 'latin1'))
    expect((await inspectPdf(overFile)).pageCount).toBe(1)
  })

  it('stops a /Pages count probe at the matching unnested dictionary close', async () => {
    const dir = await workspace()
    const nested = join(dir, 'nested-pages.pdf')
    await writeFile(
      nested,
      Buffer.from(
        '%PDF-1.4\n<< /Type /Pages << /Nested << /X 1 >> >> /Count 7 >>\n%%EOF\n',
        'latin1',
      ),
    )
    expect((await inspectPdf(nested)).pageCount).toBe(7)
    const closed = join(dir, 'closed-pages.pdf')
    await writeFile(
      closed,
      Buffer.from('%PDF-1.4\n<< /Type /Pages << /X 1 >> >> /Count 7 >>\n%%EOF\n', 'latin1'),
    )
    expect((await inspectPdf(closed)).pageCount).toBe(1)
  })

  it('cascades spaces with tens of thousands of documents without SQL parameter limits', async () => {
    const dir = await workspace()
    const repository = createRepository(dir)
    const space = repository.createSpace({ name: 'bulk', category: 'course' })
    const { path: pdfPath } = await writePdf(dir, 'bulk-one.pdf', 2, 'bulk-one')
    const doc = (await repository.importPdf({ spaceId: space.id, filePath: pdfPath })).document
    const highlight = repository.createHighlight({
      anchor: { documentId: doc.id, page: 1, exactQuote: '原文' },
      color: 'yellow',
    })
    repository.createCard({
      title: '批量来源',
      body: '内容',
      source: {
        documentId: doc.id,
        documentTitle: doc.title,
        page: 1,
        highlightId: highlight.id,
      },
    })
    const raw = new Database(join(dir, 'sova.db'))
    const now = new Date().toISOString()
    const insert = raw.prepare(
      `INSERT INTO documents
        (id, space_id, title, kind, file_path, content_hash, page_count, last_read_page,
         tags_json, created_at, updated_at)
       VALUES (?, ?, ?, 'pdf', ?, ?, 1, 1, '[]', ?, ?)`,
    )
    const extra = 33_000
    raw.transaction(() => {
      for (let index = 0; index < extra; index++) {
        insert.run(
          `bulk-doc-${index}`,
          space.id,
          `Bulk ${index}`,
          `C:\\bulk\\${index}.pdf`,
          `bulk-hash-${index}`,
          now,
          now,
        )
      }
    })()
    raw.close()

    const result = repository.deleteSpace({ spaceId: space.id, cascadeDocuments: true })
    expect(result.deletedDocumentIds).toHaveLength(extra + 1)
    expect(result.deletedDocumentIds).toContain(doc.id)
    expect(repository.listDocuments({})).toEqual([])
    expect(repository.listHighlightsByDocument({ documentId: doc.id })).toEqual([])
    expect(repository.listCards({})[0]!.source).toBeUndefined()
    expect(repository.listSpaces()).toEqual([])
  })

  it('ignores dictionary-like text in comments/strings and nested /Count probes', async () => {
    const dir = await workspace()
    const bodies = [
      '<< /Type /Pages /Note (>>) /Count 7 >>',
      '<< /Type /Pages /Note (\\)\\>>) /Count 7 >>',
      '<< /Type /Pages /Note ((>>)) /Count 7 >>',
      '<< /Type /Pages % >>\n /Count 7 >>',
      '<< /Type /Pages % >>\r /Count 7 >>',
      '<< /Type /Pages /Private << /Count 1 >> /Count 7 >>',
    ]
    for (const [index, body] of bodies.entries()) {
      const text = `%PDF-1.4\n${body}\n%%EOF\n`
      const file = join(dir, `lex-${index}.pdf`)
      await writeFile(file, Buffer.from(text, 'latin1'))
      expect((await inspectPdf(file)).pageCount, `case ${index}`).toBe(7)
      const scanner = new PdfPageScanner()
      for (const char of text) scanner.feed(char)
      scanner.end()
      expect(scanner.pageTreeCount, `byte-by-byte case ${index}`).toBe(7)
    }

    const boundary = 64 * 1024
    const prefix = '%PDF-1.4\n<< /Type /Pages '
    const note = '/Note ('
    const spaces = ' '.repeat(boundary - prefix.length - note.length - 2)
    const cross =
      prefix +
      spaces +
      note +
      '>>' +
      ') /Private << /Count 1 >> /Count 7 >>\n%%EOF\n'
    const crossFile = join(dir, 'cross-lex.pdf')
    await writeFile(crossFile, Buffer.from(cross, 'latin1'))
    expect((await inspectPdf(crossFile)).pageCount).toBe(7)
    const crossScanner = new PdfPageScanner()
    for (const char of cross) crossScanner.feed(char)
    crossScanner.end()
    expect(crossScanner.pageTreeCount).toBe(7)
  })

  it('charges failed /Count candidates such as /Counter against the non-whitespace budget', async () => {
    const dir = await workspace()
    for (const [total, expected] of [
      [4096, 7],
      [4097, 1],
    ] as const) {
      const filler = 'A'.repeat(total - '/Counter'.length)
      const text = `%PDF-1.4\n<< /Type /Pages ${filler}/Counter /Count 7 >>\n%%EOF\n`
      const file = join(dir, `counter-${total}.pdf`)
      await writeFile(file, Buffer.from(text, 'latin1'))
      expect((await inspectPdf(file)).pageCount, `total ${total}`).toBe(expected)
      const scanner = new PdfPageScanner()
      for (const char of text) scanner.feed(char)
      scanner.end()
      expect(scanner.pageTreeCount, `scanner ${total}`).toBe(expected === 7 ? 7 : 0)
    }
  })
})
