import { join } from 'node:path'
import { expect, it } from 'vitest'
import { evidenceLimit, safeExcerpt, type SaveAchievement } from '../../shared/portfolio.ts'
import { parseRequest } from '../ipc/validation.ts'
import { openDatabase } from './migrations.ts'
import { createClient, createRepository, expectCode, restoreV6, workspace, writePdf } from './test-harness.ts'

const entry: SaveAchievement = {
  title: '夜间校园动线', type: 'competition', day: '2024-02-29', area: 'research',
  work: '团队绘制校园地图', contribution: '我设计访谈提纲', outcome: '', reflection: '下次先试访',
  draft: true, evidence: [],
}

it('upgrades v6, preserves private statements and repairs missing evidence without deleting sources', async () => {
  const dir = await workspace()
  const before = openDatabase(join(dir, 'sova.db'))
  restoreV6(before)
  before.close()
  const db = createClient(dir)
  const space = await db.createSpace({ category: 'research', name: '数学建模' })
  const { path } = await writePdf(dir, 'paper.pdf', 3)
  const { document } = await db.importPdf({ spaceId: space.id, filePath: path })
  const card = await db.createCard({ title: '参考资料', body: '访谈方法', tags: [] })
  const record = await db.createCard({ title: '参赛记录', body: '复盘', tags: ['sova:journal'] })
  const value: SaveAchievement = { ...entry, spaceId: space.id, originId: record.id, evidence: [
    { kind: 'record', id: record.id }, { kind: 'pdf', id: document.id, page: 3 }, { kind: 'card', id: card.id },
    { kind: 'link', url: 'https://example.org/project' },
  ] }
  const saved = await db.saveAchievement(value)
  expect(JSON.stringify(saved)).not.toContain('filePath')
  expect(JSON.stringify(saved)).not.toContain(dir)
  expect(saved.count).toBe(4)
  await expectCode(() => db.saveAchievement(value), 'CONFLICT')
  expect(await db.searchCards({ query: '访谈提纲' })).toEqual([])
  expect(await db.findMaterials({ kind: 'record', query: '参赛' })).toEqual([expect.objectContaining({ id: record.id })])
  expect(await db.findMaterials({ kind: 'card', query: '' })).toHaveLength(1)
  expect(await db.findMaterials({ kind: 'pdf', query: '' })).toEqual([{ id: document.id, pages: 3, title: document.title }])
  expect(await db.evidenceImpact({ kind: 'space', id: space.id })).toBe(1)
  expect(await db.evidenceImpact({ kind: 'card', id: record.id })).toBe(1)
  await db.close()
  const next = createClient(dir)
  expect(await next.getAchievement({ recordId: record.id })).toEqual(saved)
  expect((await next.listAchievements({ area: 'research', spaceId: space.id, type: 'competition',
    from: entry.day, to: entry.day })).total).toBe(1)
  expect((await next.listAchievements({ from: '2025-01-01' })).total).toBe(0)
  await next.deleteDocument({ documentId: document.id })
  await next.deleteCard({ cardId: record.id })
  const broken = await next.getAchievement({ id: saved.id })
  expect(broken?.evidence.map((e) => e.missing)).toEqual([true, true, false, false])
  expect(broken?.originId).toBeUndefined()
  const { document: replacement } = await next.importPdf({ spaceId: space.id, filePath: path })
  const repaired = await next.saveAchievement({ ...entry, id: saved.id, revision: 1, draft: false,
    evidence: [{ kind: 'pdf', id: replacement.id, page: 1 }, { kind: 'card', id: card.id }] })
  expect(repaired.evidence.every((e) => !e.missing)).toBe(true)
  expect(await next.evidenceImpact({ kind: 'pdf', id: replacement.id })).toBe(1)
  await expectCode(() => next.deleteAchievement({ id: saved.id, revision: 1 }), 'CONFLICT')
  await next.deleteAchievement({ id: saved.id, revision: repaired.revision })
  expect(await next.getAchievement({ id: saved.id })).toBeNull()
  expect(await next.getCard({ cardId: card.id })).toEqual(card)
  expect(await next.listDocuments({})).toHaveLength(1)
}, 15000)

it('rolls back invalid evidence and rejects stale, duplicate or incorrectly typed edits', async () => {
  const dir = await workspace()
  const db = createRepository(dir)
  const { id: spaceId } = db.createSpace({ name: '测试', category: 'interest' })
  const { path } = await writePdf(dir, 'entry.pdf', 1)
  const { document } = await db.importPdf({ spaceId, filePath: path })
  const pdf = { kind: 'pdf' as const, id: document.id, page: 1 }
  const saved = db.portfolio.saveAchievement({ ...entry, evidence: [pdf] })
  const patch = { ...entry, title: '不应保存', id: saved.id, revision: 1 }
  await expectCode(() => db.portfolio.saveAchievement({ ...patch, evidence: [{ ...pdf, page: 2 }] }), 'INVALID_INPUT')
  await expectCode(() => db.portfolio.saveAchievement({ ...patch, evidence: [pdf, pdf] }), 'INVALID_INPUT')
  await expectCode(() => db.portfolio.saveAchievement({ ...patch, revision: 2 }), 'CONFLICT')
  await expectCode(() => db.portfolio.saveAchievement({ ...patch, evidence: [{ kind: 'card', id: pdf.id }] }), 'INVALID_INPUT')
  expect(db.portfolio.getAchievement({ id: saved.id })).toEqual(saved)
  db.portfolio.saveAchievement({ ...entry, title: '公开展示', evidence: [pdf] })
  expect(db.portfolio.evidenceImpact({ kind: 'pdf', id: pdf.id })).toBe(2)
  db.portfolio.saveAchievement({ ...patch, evidence: [] })
  expect(db.portfolio.evidenceImpact({ kind: 'pdf', id: pdf.id })).toBe(1)
  expect(db.listDocuments({})).toHaveLength(1)
})

it('omits embedded credentials, signed links and encoded device paths from free text', () => {
  const publicWork = '地图见 https://example.org/map?year=2026'
  const lines = [
    publicWork, 'OPENAI_API_KEY=example', 'AWS_SECRET_ACCESS_KEY=example', 'https://user:pass@example.org',
    '见 https://example.org/?signature=example', 'https://example.org/?%74oken=example', 'D%3A%5Cpaper.pdf',
  ]
  expect(safeExcerpt(lines.join('\n'))).toBe(publicWork)
})

it('restricts IPC shapes, links and copyable lines', () => {
  for (const evidence of [
    [{ kind: 'pdf', id: 'p', page: 0 }], [{ kind: 'card', id: 'p', filePath: 'x' }],
    ...['file:///paper', 'javascript:alert(1)', 'https://foo:bar@example.org', 'https://example.org/?token=private']
      .map((url) => [{ kind: 'link', url }]),
    Array(evidenceLimit + 1).fill({ kind: 'record', id: 'r' }),
  ]) expect(() => parseRequest('portfolio.save', [{ ...entry, evidence }])).toThrow()
  expect(safeExcerpt(['贡献', 'API_KEY=private', 'file:///x', '笔记 /Users/person/file', 'D:\\test.pdf'].join('\n'))).toBe('贡献')
})
