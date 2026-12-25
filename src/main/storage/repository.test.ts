import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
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
})
