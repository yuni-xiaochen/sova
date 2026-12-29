import { expect, it } from 'vitest'
import type { KnowledgeCard, StudyDocument } from '../../../../shared/index.ts'
import { todaySummary } from './todaySummary.ts'
import {
  entryKind, entryTags, isComplete, localDay, mapEntries, monthDays, toggleStatus,
} from './entries.ts'

const now = new Date(2026, 0, 1, 0, 15).toISOString()
const card: KnowledgeCard = {
  id: 'a', title: '简历', body: '', tags: ['求职'], relatedCardIds: [],
  createdAt: now, updatedAt: now,
}

it('preserves ordinary tags and completion when moving a goal between areas', () => {
  const original = { ...card, tags: entryTags('goal', 'career', card.tags) }
  expect(entryKind(original)).toBe('goal')
  const completed = { ...card, tags: entryTags('goal', 'research', toggleStatus(original)) }
  expect(isComplete(completed)).toBe(true)
  expect(completed.tags).toContain('求职')
  expect(completed.tags).not.toContain('sova:area:career')
  expect(mapEntries([completed], [], [])[0].area).toBe('research')
  expect(isComplete({ ...card, tags: toggleStatus(completed) })).toBe(false)
  expect(card.tags).toEqual(['求职'])
})

it('moves and detaches a completed goal only when a space choice is made', () => {
  const spaces = ['a', 'b'].map((id) => ({
    id, name: id, category: 'career' as const, createdAt: now, updatedAt: now,
  }))
  const first = { ...card, tags: entryTags('goal', 'career', card.tags, 'a') }
  const moved = { ...card, tags: entryTags('goal', 'career', toggleStatus(first), 'b') }
  expect(mapEntries([moved], spaces, [])[0].projectId).toBe('b')
  expect(moved.tags).not.toContain('sova:space:a')
  const unavailable = mapEntries([moved], [], [])[0]
  expect(unavailable.projectId).toBeUndefined()
  const retained = entryTags(unavailable.kind, unavailable.area, moved.tags, unavailable.projectId)
  expect(retained).toContain('sova:space:b')
  const detached = { ...moved, tags: entryTags('goal', 'career', retained, '') }
  expect(mapEntries([detached], spaces, [])[0].projectId).toBeUndefined()
  expect(detached.tags).toContain('求职')
  expect(isComplete(detached)).toBe(true)
})

it('preserves source cards and sorts by creation in local time', () => {
  const source = { documentId: 'd', documentTitle: '课件', page: 1, exactQuote: '线性' }
  const tags = entryTags('journal', 'career', [], 'other')
  const doc: StudyDocument = {
    id: 'd', spaceId: 's', title: '课件', kind: 'pdf', filePath: '', contentHash: '',
    lastReadPage: 1, pageCount: 5, tags: [], createdAt: now, updatedAt: now,
  }
  const entries = mapEntries(
    [{ ...card, tags }, { ...card, id: 'b', source, tags }],
    [{ id: 's', name: '课程', category: 'course', createdAt: now, updatedAt: now }],
    [doc],
  )
  expect(entries[0]).toMatchObject({ kind: 'knowledge', area: 'course', projectId: 's', card: { source } })
  expect(entries[1]).toMatchObject({ kind: 'journal', area: 'career', day: '2026-01-01' })
  expect(entryKind(card)).toBe('knowledge')
  expect(entryTags('knowledge', undefined, tags)).toEqual(tags)
})

it('fills Monday-first weeks across leap days and year boundaries', () => {
  const february = monthDays(2024, 1).map(localDay)
  expect(february[0]).toBe('2024-01-29')
  expect(february).toContain('2024-02-29')
  expect(february.at(-1)).toBe('2024-03-03')
  expect(localDay(monthDays(2026, 0)[0])).toBe('2025-12-29')
  expect(localDay(monthDays(2026, 11).at(-1)!)).toBe('2027-01-03')
  expect(localDay(new Date(NaN))).toBe('')
})

it('bounds active goals, filters by local date and respects the selected document', () => {
  const day = '2026-01-01'
  const active = Array.from({ length: 4 }, (_, i) => ({
    ...card, id: String(i), tags: entryTags('goal'),
  }))
  const entries = mapEntries([
    ...active, { ...card, tags: toggleStatus(active[0]) },
    { ...card, id: 'before', createdAt: '2025-12-31T23:59:00' },
    { ...card, id: 'new', tags: entryTags('journal') },
  ], [], [])
  const docs = [{ id: 'b', updatedAt: now }, { id: 'c', updatedAt: '2026-02-01' }] as StudyDocument[]
  const summary = todaySummary(entries, docs, day, 'b')
  expect(summary.goals.map((goal) => goal.card.id)).toEqual(['3', '2', '1'])
  expect(summary.goalCount).toBe(4)
  expect(summary.notes.map((note) => note.card.id)).toEqual(['new'])
  expect(summary.doc).toBe(docs[0])
  expect(todaySummary(entries, docs, day, 'deleted').doc).toBe(docs[1])
  expect(todaySummary(entries, [], day).previous?.card.id).toBe('before')
  expect(todaySummary([], [], day).empty).toBe(true)
})
