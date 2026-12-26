import { mkdir, realpath, rename, symlink } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { createPdfHandler } from './pdf-protocol.ts'
import { openDatabase } from './storage/migrations.ts'
import { createRepository, workspace, writePdf } from './storage/test-harness.ts'

const rect = { x: 0.1, y: 0.2, width: 0.3, height: 0.04 }

function handlerFor(repository: ReturnType<typeof createRepository>) {
  return createPdfHandler({
    getDocumentFile: async (id) => repository.getDocumentFile(id),
  })
}

it('stores the canonical real path when importing through a directory junction', async () => {
  const dir = await workspace()
  const real = join(dir, 'real')
  await mkdir(real)
  const { path, bytes } = await writePdf(real, 'book.pdf', 4, 'junction')
  const canonical = await realpath(path)
  const link = join(dir, 'link')
  await symlink(real, link, process.platform === 'win32' ? 'junction' : 'dir')
  const repository = createRepository(dir)
  const space = repository.createSpace({ name: '学习', category: 'course' })
  const imported = await repository.importPdf({
    spaceId: space.id,
    filePath: join(link, 'book.pdf'),
  })
  expect(imported.duplicated).toBe(false)
  expect(imported.document.filePath).toBe(canonical)
  const head = await handlerFor(repository)(
    new Request(`sova-pdf://doc/${imported.document.id}`, { method: 'HEAD' }),
  )
  expect(head.status).toBe(200)
  expect(head.headers.get('Content-Length')).toBe(String(bytes.length))
})

it('repoints a duplicate with an unusable junction path and keeps annotations', async () => {
  const dir = await workspace()
  const real = join(dir, 'real')
  await mkdir(real)
  const { path, bytes } = await writePdf(real, 'book.pdf', 4, 'relink')
  const canonical = await realpath(path)
  const link = join(dir, 'link')
  await symlink(real, link, process.platform === 'win32' ? 'junction' : 'dir')
  const repository = createRepository(dir)
  const space = repository.createSpace({ name: '学习', category: 'course' })
  const first = await repository.importPdf({ spaceId: space.id, filePath: canonical })
  const highlight = repository.createHighlight({
    anchor: { documentId: first.document.id, page: 2, exactQuote: '原文', rects: [rect] },
    color: 'yellow',
  })
  const card = repository.createCard({
    title: '卡片',
    body: '内容',
    source: {
      documentId: first.document.id,
      documentTitle: first.document.title,
      page: 2,
      quote: '原文',
      highlightId: highlight.id,
    },
  })
  const linked = repository.updateHighlight({ highlightId: highlight.id, linkedCardId: card.id })
  repository.updateDocumentProgress({ documentId: first.document.id, lastReadPage: 3 })

  const db = openDatabase(join(dir, 'sova.db'))
  try {
    db.prepare('UPDATE documents SET file_path = ? WHERE id = ?').run(
      join(link, 'book.pdf'),
      first.document.id,
    )
  } finally {
    db.close()
  }
  const handler = handlerFor(repository)
  const broken = await handler(
    new Request(`sova-pdf://doc/${first.document.id}`, { method: 'HEAD' }),
  )
  expect(broken.status).toBe(409)
  expect(broken.headers.get('X-Sova-Pdf-Error')).toBe('FILE_INVALID')

  const again = await repository.importPdf({ spaceId: space.id, filePath: canonical })
  expect(again.duplicated).toBe(true)
  expect(again.document).toMatchObject({
    id: first.document.id,
    filePath: canonical,
    lastReadPage: 3,
  })
  expect(again.document.updatedAt >= first.document.updatedAt).toBe(true)
  expect(repository.listHighlightsByDocument({ documentId: first.document.id })).toEqual([linked])
  expect(repository.listCards({})).toEqual([card])
  const head = await handler(
    new Request(`sova-pdf://doc/${first.document.id}`, { method: 'HEAD' }),
  )
  expect(head.status).toBe(200)
  expect(head.headers.get('Content-Length')).toBe(String(bytes.length))
})

it('repoints a duplicate document after the original file is moved', async () => {
  const dir = await workspace()
  const { path } = await writePdf(dir, 'before.pdf', 2, 'moved')
  const moved = join(dir, 'after.pdf')
  const repository = createRepository(dir)
  const space = repository.createSpace({ name: '学习', category: 'course' })
  const first = await repository.importPdf({ spaceId: space.id, filePath: path })
  const highlight = repository.createHighlight({
    anchor: { documentId: first.document.id, page: 1, exactQuote: '原文' },
    color: 'green',
  })
  await rename(path, moved)
  const again = await repository.importPdf({ spaceId: space.id, filePath: moved })
  expect(again.duplicated).toBe(true)
  expect(again.document.id).toBe(first.document.id)
  expect(again.document.filePath).toBe(await realpath(moved))
  expect(repository.listHighlightsByDocument({ documentId: first.document.id })).toEqual([
    highlight,
  ])
})
