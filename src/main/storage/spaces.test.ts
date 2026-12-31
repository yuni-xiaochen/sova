import { join } from 'node:path'
import { expect, it } from 'vitest'
import { currentSemester, validDay } from '../../shared/spaces.ts'
import { parseRequest } from '../ipc/validation.ts'
import { openDatabase } from './migrations.ts'
import { createClient, createRepository, expectCode, restoreV4, workspace, writePdf } from './test-harness.ts'

const spring = { action: 'saveSemester', name: '春季', startsOn: '2028-02-29', endsOn: '2028-06-30' } as const
const autumn = { ...spring, startsOn: '2028-09-01', endsOn: '2029-01-15' }

it('resolves inclusive local days but never guesses across overlapping terms or holidays', () => {
  const first = { ...spring, id: 'a' }
  expect(currentSemester([first], first.startsOn)).toEqual(first)
  expect(currentSemester([first], first.endsOn)).toEqual(first)
  expect(currentSemester([first], '2028-07-01')).toBeUndefined()
  expect(currentSemester([first, { ...first, id: 'b' }], first.startsOn)).toBeUndefined()
  expect(validDay('2027-02-29')).toBe(false)
  for (const value of [
    { ...spring, endsOn: '2028-02-30' }, { action: 'favorite', spaceId: '1', value: 0 },
    { action: 'assign', spaceId: '1', semesterIds: [''] }, { action: 'clearRecent', scope: 'all' },
    { action: 'select', selection: {} },
  ]) expect(() => parseRequest('spaces.organize', [value])).toThrow()
})

it('upgrades an existing library without inferring links or changing records and reading positions', async () => {
  const dir = await workspace()
  const old = createClient(dir)
  const space = await old.createSpace({ name: '校园广播站', category: 'interest', semester: '春季' })
  const other = await old.createSpace({ name: '项目', category: 'research' })
  const { path } = await writePdf(dir, 'report.pdf', 8)
  const { document: doc } = await old.importPdf({ spaceId: space.id, filePath: path })
  const documentId = doc.id
  await old.updateDocumentProgress({ documentId, lastReadPage: 6 })
  const mark = await old.createHighlight({ anchor: { documentId, page: 6, exactQuote: '手记' }, color: 'rose' })
  const card = await old.createCard({ title: '第一次采访', body: '', tags: ['sova:journal'] })
  await old.close()
  const db = openDatabase(join(dir, 'sova.db'))
  restoreV4(db)
  db.close()
  const client = createClient(dir)
  const spaceId = space.id
  const [a] = (await client.organizeSpace(spring)).semesters
  const [b] = (await client.organizeSpace(autumn)).semesters
  expect((await client.spaceOrganizer()).links).toEqual([])
  await client.organizeSpace({ action: 'assign', spaceId, semesterIds: [a.id, a.id, b.id] })
  await client.organizeSpace({ action: 'favorite', spaceId, value: true })
  await client.organizeSpace({ action: 'visit', spaceId, documentId })
  await client.organizeSpace({ action: 'visit', spaceId: other.id })
  await client.organizeSpace({ action: 'visit', spaceId })
  await client.organizeSpace({ action: 'select', selection: { semesterId: b.id } })
  await client.organizeSpace({ ...autumn, id: b.id, name: '秋季' })
  await client.close()
  const reopened = createClient(dir)
  const state = await reopened.spaceOrganizer()
  expect(state).toMatchObject({
    selection: { semesterId: b.id }, favorites: [spaceId], semesters: [{ name: '秋季' }, { name: '春季' }],
    recent: [{ spaceId, documentId }, { spaceId: other.id }],
  })
  expect(state.links).toHaveLength(2)
  const next = await reopened.organizeSpace({ action: 'deleteSemester', semesterId: b.id })
  expect(next).toMatchObject({ selection: 'all', links: [{ spaceId, semesterId: a.id }] })
  await reopened.organizeSpace({ action: 'assign', spaceId, semesterIds: [] })
  await reopened.organizeSpace({ action: 'favorite', spaceId, value: false })
  expect(await reopened.organizeSpace({ action: 'clearRecent' })).toMatchObject({ links: [], favorites: [], recent: [] })
  expect(await reopened.listSpaces()).toEqual([space, other])
  expect(await reopened.listCards({})).toEqual([{ ...card, event: { ...card.event, inferred: true } }])
  expect(await reopened.listHighlightsByDocument({ documentId })).toEqual([mark])
  expect(await reopened.listDocuments({})).toMatchObject([{ id: documentId, lastReadPage: 6 }])
})

it('rolls back missing links and removes navigation metadata when deleting a space', async () => {
  const db = createRepository(await workspace())
  const semesterId = db.organizeSpace(spring).semesters[0].id
  const props = { name: '摄影社', category: 'interest' } as const
  const spaceId = db.createSpace({ ...props, semesterId }).id
  await expectCode(() => db.createSpace({ ...props, semesterId: 'missing' }), 'NOT_FOUND')
  await expectCode(() => db.organizeSpace({ action: 'assign', spaceId, semesterIds: ['missing'] }), 'NOT_FOUND')
  await expectCode(() => db.organizeSpace({ ...spring, startsOn: '2028-07-01' }), 'INVALID_INPUT')
  expect(db.listSpaces()).toHaveLength(1)
  expect(db.spaceOrganizer().links).toEqual([{ spaceId, semesterId }])
  db.organizeSpace({ action: 'visit', spaceId })
  db.organizeSpace({ action: 'favorite', spaceId, value: true })
  db.deleteSpace({ spaceId })
  expect(db.spaceOrganizer()).toMatchObject({ links: [], favorites: [], recent: [] })
})
