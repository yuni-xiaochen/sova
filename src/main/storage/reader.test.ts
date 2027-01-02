import { realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { parseRequest } from '../ipc/validation.ts'
import { openDatabase } from './migrations.ts'
import { createClient, restoreV4, workspace, writePdf } from './test-harness.ts'

const rect = { x: 0.1, y: 0.3, width: 0.4, height: 0.2 }

it('upgrades v3, round-trips rects via storage RPC and recovers damaged geometry', async () => {
  const dir = await workspace()
  const file = join(dir, 'sova.db')
  const old = openDatabase(file)
  restoreV4(old)
  old.exec(
    `ALTER TABLE highlights DROP COLUMN rects_json; ALTER TABLE cards DROP COLUMN source_anchor_json;
     DELETE FROM schema_migrations WHERE version>=4; PRAGMA user_version=3`,
  )
  old.close()
  const db = openDatabase(file)
  try {
    expect(db.pragma('user_version', { simple: true })).toBe(7)
    const client = createClient(dir)
    const { path } = await writePdf(dir, 'book.pdf', 5)
    const space = await client.createSpace({ name: '学习', category: 'course' })
    const { document: doc } = await client.importPdf({ spaceId: space.id, filePath: path })
    const documentId = doc.id
    expect(await client.getDocumentFile(documentId)).toEqual({
      id: documentId,
      filePath: await realpath(path),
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

it('keeps older highlights across shrinking and growing page counts', async () => {
  const dir = await workspace()
  const client = createClient(dir)
  const { path } = await writePdf(dir, 'book.pdf', 8)
  const space = await client.createSpace({ name: '课本', category: 'course' })
  const {
    document: { id: documentId },
  } = await client.importPdf({ spaceId: space.id, filePath: path })
  const anchor = { documentId, page: 7, exactQuote: '原文', rects: [rect] }
  const existing = await client.createHighlight({ anchor, color: 'rose' })
  await client.updateDocumentProgress({ documentId, lastReadPage: 8, pageCount: 3 })
  expect(await client.listHighlightsByDocument({ documentId })).toEqual([existing])
  await expect(client.createHighlight({ anchor, color: 'green' })).rejects.toThrow()
  expect(
    await client.updateDocumentProgress({ documentId, lastReadPage: 9, pageCount: 10 }),
  ).toMatchObject({ lastReadPage: 9, pageCount: 10 })
  expect(
    (await client.updateHighlight({ highlightId: existing.id, color: 'indigo' })).anchor,
  ).toEqual(anchor)
})

it('persists a second occurrence as a card without creating a highlight, even across reopen', async () => {
  const dir = await workspace()
  const client = createClient(dir)
  const { path } = await writePdf(dir, 'file.pdf', 2)
  const space = await client.createSpace({ name: '代数', category: 'course' })
  const {
    document: { id: documentId },
  } = await client.importPdf({ spaceId: space.id, filePath: path })
  const source = {
    documentId,
    documentTitle: '代数',
    page: 2,
    quote: 'abc',
    exactQuote: 'abc',
    prefix: 'abc - ',
    suffix: '!',
    startOffset: 6,
    endOffset: 9,
    rects: [{ ...rect, x: 0.52 }],
  }
  const { id: cardId } = await client.createCard({ title: '短语', body: 'abc', source })
  await client.updateCard({ cardId, body: 'new' })
  await client.close()
  const another = createClient(dir)
  expect((await another.listCards({ documentId }))[0].source).toEqual(source)
  expect(await another.listHighlightsByDocument({ documentId })).toEqual([])
  const changed = { ...source, startOffset: 0, endOffset: 3, prefix: '', rects: [rect] }
  expect((await another.updateCard({ cardId, source: changed })).source).toEqual(changed)
  const db = openDatabase(join(dir, 'sova.db'))
  try {
    for (const bad of ['{', '{"rects":[{}]}', '{"page":999,"prefix":"injected"}']) {
      db.prepare('UPDATE cards SET source_anchor_json=?').run(bad)
      expect((await another.listCards({ documentId }))[0].source).toEqual({
        documentId,
        documentTitle: '代数',
        page: 2,
        quote: 'abc',
      })
    }
    await another.updateCard({ cardId, source: null })
    expect(db.prepare('SELECT source_anchor_json FROM cards').get()).toEqual({
      source_anchor_json: null,
    })
  } finally {
    db.close()
  }
})

it('rejects off-page geometry and clips small positive overshoot on every source path', () => {
  const source = { documentId: 'a', documentTitle: 'title', page: 1 }
  for (const fields of [
    { rects: [{ ...rect, x: 1, width: 0.0005 }] },
    { rects: [{ ...rect, y: 1, height: 0.0001 }] },
    { rects: [{ ...rect, x: 0.4, width: Number.MIN_VALUE }] },
    { startOffset: 8, endOffset: 1 },
    { suffix: 3 },
    { rects: [{ ...rect, bad: true }] },
  ]) {
    const input = { ...source, ...fields }
    expect(() =>
      parseRequest('cards.create', [{ title: 'x', body: 'abc', source: input }]),
    ).toThrow()
    expect(() => parseRequest('cards.update', [{ cardId: 'c', source: input }])).toThrow()
  }
  const result = parseRequest('cards.create', [
    {
      title: 'x',
      body: 'abc',
      source: { ...source, rects: [{ x: 0.75, y: 0.5, width: 0.2501, height: 0.5005 }] },
    },
  ])
  expect(result.source?.rects).toEqual([{ x: 0.75, y: 0.5, width: 0.25, height: 0.5 }])
})

it.each([1, 2, 3, 4])('migrates a v%i database and can reopen it repeatedly', async (version) => {
  const file = join(await workspace(), 'sova.db')
  const db = openDatabase(file)
  restoreV4(db)
  db.exec('ALTER TABLE cards DROP COLUMN source_anchor_json')
  if (version < 4) db.exec('ALTER TABLE highlights DROP COLUMN rects_json')
  if (version === 1) db.exec('DROP TABLE pending_secret_commits')
  if (version === 2) db.exec('ALTER TABLE pending_secret_commits DROP COLUMN commit_id')
  db.prepare('DELETE FROM schema_migrations WHERE version > ?').run(version)
  db.pragma('user_version = ' + version)
  db.close()
  for (let i = 0; i < 2; i++) {
    const reopened = openDatabase(file)
    try {
      expect(reopened.pragma('user_version', { simple: true })).toBe(7)
      expect(reopened.prepare('SELECT source_anchor_json FROM cards').all()).toEqual([])
      expect(reopened.prepare('SELECT rects_json FROM highlights').all()).toEqual([])
    } finally {
      reopened.close()
    }
  }
})
