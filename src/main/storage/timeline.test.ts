import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { openDatabase } from './migrations.ts'
import { createClient, createRepository, expectCode, restoreV6, workspace, writePdf } from './test-harness.ts'

const record = { title: '第一次演出', body: '私人复盘', tags: ['sova:journal', '民乐', 'sova:area:interest'] }
const day = '2024-02-29'

it('upgrades v5 in place, leaves unknown completion dates unknown, preserves evidence and exclusions', async () => {
  const dir = await workspace()
  const old = createClient(dir)
  const space = await old.createSpace({ name: '民乐团', category: 'interest' })
  const { path } = await writePdf(dir, 'piece.pdf', 2)
  const { document } = await old.importPdf({ spaceId: space.id, filePath: path })
  const source = { documentId: document.id, documentTitle: document.title, page: 1, exactQuote: '排练' }
  const pdf = await old.createCard({ ...record, source })
  const plain = await old.createCard({ ...record, tags: ['成长记录', '民乐'] })
  const journal = await old.createCard({ ...record, relatedCardIds: [pdf.id] })
  const goal = await old.createCard({ ...record, tags: ['sova:goal', 'sova:done'] })
  await old.close()
  const db = openDatabase(join(dir, 'sova.db'))
  restoreV6(db)
  db.exec('DROP TABLE card_dates; DELETE FROM schema_migrations WHERE version=6; PRAGMA user_version=5')
  db.close()
  const client = createClient(dir)
  const upgraded = await client.listCards({})
  expect(upgraded).toEqual([pdf, plain, journal, goal].map((card) =>
    card.event ? { ...card, event: { day: card.event.day, milestone: false, inferred: true } } : card))
  expect((await client.timeline({})).items).toHaveLength(2)
  expect((await client.updateCard({ cardId: goal.id, title: '已完成' })).event?.completedAt).toBeUndefined()
  await client.deleteDocument({ documentId: document.id })
  expect((await client.updateCard({ cardId: pdf.id, title: '乐谱' })).event).toBeNull()
  await client.close()
  const again = createClient(dir)
  expect((await again.timeline({})).items.map((i) => i.id).sort()).toEqual([goal.id, journal.id].sort())
  expect((await again.getCard({ cardId: journal.id })).relatedCardIds).toEqual([pdf.id])
})

it('saves civil days, flags and completion transitions in the card transaction', async () => {
  const db = createRepository(await workspace())
  const { id: cardId } = db.createCard({ ...record, tags: ['sova:goal'], event: { day, milestone: true } })
  const completed = db.updateCard({ cardId, tags: ['sova:goal', 'sova:done'] })
  expect(completed.event).toEqual({ day, inferred: false, milestone: true, completedAt: completed.updatedAt })
  expect(db.updateCard({ cardId, title: '排练' }).event).toEqual(completed.event)
  const reopened = db.updateCard({ cardId, tags: ['sova:goal'], event: { day: '2023-12-31' } })
  expect(reopened.event).toEqual({ day: '2023-12-31', inferred: false, milestone: true })
  await expectCode(() => db.updateCard({ cardId, title: '回滚', body: '丢失', event: { day: '2025-02-29' } }), 'INVALID_INPUT')
  await expectCode(() => db.createCard({ ...record, tags: [], event: { day } }), 'INVALID_INPUT')
  expect(db.listCards({})).toEqual([reopened])
  expect(db.calendar({ from: '2023-12-31', to: '2024-01-01' })).toEqual(['2023-12-31'])
  db.deleteCard({ cardId })
  expect(db.timeline({}).items).toEqual([])
  await expectCode(() => db.getCard({ cardId }), 'NOT_FOUND')
})

it('keeps cursor order stable on tied days, returns summaries only and bounds the home payload', async () => {
  const db = createRepository(await workspace())
  const spaceId = db.createSpace({ name: '民乐团', category: 'interest' }).id
  const tags = [...record.tags, 'sova:space:' + spaceId]
  const ids = Array.from({ length: 127 }, (_, i) =>
    db.createCard({ ...record, tags, event: { day, milestone: i === 0 } }).id)
  db.createCard({ ...record, event: { day: '2023-12-31' } })
  const query = { from: day, to: day, area: 'interest' as const, spaceId, limit: 27 }
  const all = []
  let page = db.timeline(query)
  for (;;) {
    all.push(...page.items)
    if (!page.next) break
    page = db.timeline({ ...query, cursor: page.next })
  }
  expect(all.map((item) => item.id)).toEqual([...ids].sort().reverse())
  expect(all[0]).not.toHaveProperty('body')
  expect(db.timeline({ ...query, milestonesOnly: true }).items.map((i) => i.id)).toEqual([ids[0]])
  expect(db.timeline({ area: 'course' }).items).toHaveLength(0)
  expect(db.timeline({ spaceId: 'other' }).items).toHaveLength(0)
  const home = db.home({ day })
  expect(home.noteCount).toBe(127)
  expect(home.cards.map((card) => card.id).slice(-5)).toContain(ids.at(-1))
  expect(home.cards.length).toBeLessThanOrEqual(6)
  expect(home.memory).toBeUndefined()
  expect(db.home({ day: '2028-02-29' }).memory?.day).toBe(day)
  expect(db.home({ day: '2028-03-01' }).memory).toBeUndefined()
  expect(db.listCards({ day })).toHaveLength(127)
})

it('reopens and edits the same leap day from zones on opposite sides of the date line', async () => {
  const dir = await workspace()
  const db = createRepository(dir)
  const { id } = db.createCard({ ...record, event: { day, milestone: true } })
  db.close()
  const script = `
    import { StorageRepository } from './src/main/storage/repository.ts'
    const store = new StorageRepository(process.argv[1])
    const card = store.updateCard({ cardId: process.argv[2], body: '补充演出记录' })
    const result = store.calendar({ from: '2024-02-28', to: '2024-03-01' })
    console.log(JSON.stringify([new Date('2024-02-29T08:00:00Z').getDate(), card.event.day, result]))
    store.close()
  `
  for (const [TZ, date] of [['Pacific/Honolulu', 28], ['Pacific/Kiritimati', 29]] as const) {
    const { stdout } = await promisify(execFile)(process.execPath, [
      '--experimental-strip-types', '--input-type=module', '-e', script, join(dir, 'sova.db'), id,
    ], { env: { ...process.env, TZ } })
    expect(JSON.parse(stdout)).toEqual([date, day, [day]])
  }
}, 15000)
