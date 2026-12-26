import { join } from 'node:path'
import { expect, it } from 'vitest'
import { parseRequest } from '../ipc/validation.ts'
import { openDatabase } from './migrations.ts'
import { createClient, workspace, writePdf } from './test-harness.ts'

const rect = { x: 0.1, y: 0.3, width: 0.4, height: 0.2 }

it('upgrades v3, round-trips rects via storage RPC and recovers damaged geometry', async () => {
  const dir = await workspace()
  const file = join(dir, 'sova.db')
  const old = openDatabase(file)
  old.exec(
    'ALTER TABLE highlights DROP COLUMN rects_json; DELETE FROM schema_migrations WHERE version=4; PRAGMA user_version=3',
  )
  old.close()
  const db = openDatabase(file)
  try {
    expect(db.pragma('user_version', { simple: true })).toBe(4)
    const client = createClient(dir)
    const { path } = await writePdf(dir, 'book.pdf', 5)
    const space = await client.createSpace({ name: '学习', category: 'course' })
    const { document: doc } = await client.importPdf({ spaceId: space.id, filePath: path })
    const documentId = doc.id
    expect(await client.getDocumentFile(documentId)).toEqual({
      id: documentId,
      filePath: path,
      contentHash: doc.contentHash,
    })
    expect(await client.getDocumentFile('unknown')).toBeNull()
    await client.updateDocumentProgress({ documentId, lastReadPage: 5 })
    expect(
      await client.updateDocumentProgress({ documentId, lastReadPage: 5, pageCount: 2 }),
    ).toMatchObject({ pageCount: 2, lastReadPage: 2 })
    await expect(client.updateDocumentProgress({ documentId, lastReadPage: 3 })).rejects.toThrow()
    await expect(
      client.updateDocumentProgress({ documentId, lastReadPage: 1, pageCount: 0 }),
    ).rejects.toThrow()
    const anchor = { documentId, page: 1, exactQuote: '学习' }
    const mark = await client.createHighlight({
      anchor: { ...anchor, rects: [rect] },
      color: 'green',
    })
    expect(
      (await client.updateHighlight({ highlightId: mark.id, color: 'rose' })).anchor.rects,
    ).toEqual([rect])
    const list = () => client.listHighlightsByDocument({ documentId })
    expect((await list())[0].anchor.rects).toEqual([rect])
    for (const bad of ['{', '[{}]']) {
      db.prepare('UPDATE highlights SET rects_json=?').run(bad)
      expect((await list())[0].anchor).toEqual(anchor)
    }
    const plain = await client.createHighlight({ anchor, color: 'indigo' })
    expect(db.prepare('SELECT rects_json FROM highlights WHERE id=?').get(plain.id)).toEqual({
      rects_json: null,
    })
  } finally {
    db.close()
  }
})

it('validates geometry and optional counts at the IPC boundary', () => {
  const request = (rects: unknown) =>
    parseRequest('highlights.create', [
      { anchor: { documentId: 'a', page: 1, exactQuote: 'x', rects }, color: 'green' },
    ])
  expect(request([rect])).toBeDefined()
  for (const bad of [
    null,
    {},
    Array(201).fill(rect),
    [null],
    [{ ...rect, x: NaN }],
    [{ ...rect, x: -1 }],
    [{ ...rect, y: 1 }],
    [{ ...rect, width: 0 }],
    [{ ...rect, height: Infinity }],
    [{ ...rect, extra: 0 }],
  ])
    expect(() => request(bad)).toThrow()
  for (const pageCount of [0, 1.1, 2 ** 31, Infinity])
    expect(() =>
      parseRequest('documents.updateProgress', [{ documentId: 'a', lastReadPage: 1, pageCount }]),
    ).toThrow()
})
