import { expect, it } from 'vitest'
import { findVisit, travel, visit, type Navigation } from './navigation.ts'

const initial: Navigation = {
  view: 'today', back: [], forward: [], selectionVersion: 0, listPage: 0, scrollTop: 0, query: '',
}

it('restores filters, search input, pagination and position without retaining resource contents', () => {
  const search = { ...initial, ...visit(initial, { view: 'search' }), query: '实习', listPage: 2, scrollTop: 90 }
  const reader = { ...search, ...visit(search, { view: 'reader', documentId: 'doc', spaceId: 's' }) }
  const library = {
    spaces: [{ id: 's' }], documents: [{ id: 'doc' }],
  } as Pick<Parameters<typeof travel>[0], 'spaces' | 'documents'>
  const previous = travel({ ...library, ...reader }, 'back')!
  expect(previous).toMatchObject({ view: 'search', query: '实习', scrollTop: 90, listPage: 2 })
  expect(travel({ ...library, ...reader, ...previous }, 'forward')).toMatchObject({
    view: 'reader', documentId: 'doc', spaceId: 's',
  })
  const next = { ...reader, ...previous, ...visit({ ...reader, ...previous }, {
    view: 'journal', area: 'interest', day: '2026-05-21',
  }) }
  expect(next.forward).toEqual([])
  expect(next.calendarMonth).toBe('2026-05')
})

it('skips a stale empty reader and removed personal spaces after the first space is created', () => {
  const empty = { ...initial, ...visit(initial, { view: 'reader' }) }
  const removed = { ...empty, ...visit(empty, { view: 'space', projectId: 'gone' }) }
  const current = { ...removed, ...visit(removed, { view: 'space', projectId: 'new' }) }
  const spaces = [{ id: 'new', name: '空间', category: 'career' as const, createdAt: '', updatedAt: '' }]
  expect(travel({ ...current, documents: [], spaces }, 'back')?.view).toBe('today')
})

it('skips removed resources, coalesces identical visits and bounds history', () => {
  const reader = { ...initial, ...visit(initial, { view: 'reader', documentId: 'gone' }) }
  const current = { ...reader, ...visit(reader, { view: 'overview' }), documents: [], spaces: [] }
  expect(findVisit(current, 'back')).toBe(0)
  expect(travel(current, 'back')?.view).toBe('today')
  const unchanged = { ...current, ...visit(current, { view: 'overview' }) }
  expect(unchanged.back.length).toBe(2)
  let state: Navigation = unchanged
  for (let i = 0; i < 150; i++) state = { ...state, ...visit(state, { view: i % 2 ? 'today' : 'goals' }) }
  expect(state.back.length).toBe(50)
})
