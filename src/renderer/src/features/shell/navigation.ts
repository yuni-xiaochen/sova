import type { PortfolioFilter } from '../portfolio/model.ts'
import type { CourseSpace, StudyDocument } from '../../../../shared/index.ts'
import type { Area, Destination } from '../workspace/entries.ts'

interface Route {
  view: Destination
  portfolioFilter?: PortfolioFilter
  timelineFilter?: { spaceId?: string; semesterId?: string; milestonesOnly?: boolean }
  area?: Area
  day?: string
  documentId?: string
  spaceId?: string
  // The workspace being browsed is independent of the selected PDF in the reader.
  projectId?: string
  spaceTab?: 'overview' | 'documents' | 'entries' | 'goals'
}

interface Visit extends Route {
  query: string
  listPage: number
  scrollTop: number
  focusedId?: string
  calendarMonth?: string
}

export interface Navigation extends Visit {
  back: Visit[]
  forward: Visit[]
  selectionVersion: number
}

export type Direction = 'back' | 'forward'

// Snapshot only navigation state. Never carry a card, editor draft or document path.
function snapshot(state: Navigation): Visit {
  const { view, area, day, query, listPage, scrollTop, calendarMonth, focusedId } = state
  const reader = view === 'reader' ? { spaceId: state.spaceId, documentId: state.documentId } : {}
  return { view, area, day, query, listPage, scrollTop, calendarMonth, focusedId,
    projectId: state.projectId, spaceTab: state.spaceTab, timelineFilter: state.timelineFilter,
    portfolioFilter: state.portfolioFilter, ...reader }
}

function activate(state: Navigation, next: Visit) {
  return {
    ...next,
    timelineFilter: next.timelineFilter,
    portfolioFilter: next.portfolioFilter,
    projectId: next.projectId,
    spaceTab: next.spaceTab,
    savedRecord: undefined,
    pendingJump: undefined,
    assistantOpen: false,
    selectionVersion: state.selectionVersion + 1,
  }
}

export function visit(state: Navigation, route: Route) {
  const current = snapshot(state)
  const next: Visit = {
    area: undefined, day: undefined, calendarMonth: route.day?.slice(0, 7),
    focusedId: undefined, listPage: 0, query: '', scrollTop: 0, ...route,
  }
  const same = current.view === next.view && current.area === next.area && current.projectId === next.projectId &&
    current.day === next.day && current.documentId === next.documentId && current.spaceId === next.spaceId
  if (same) return activate(state, current)
  return {
    ...activate(state, next),
    back: [...state.back.slice(-49), current],
    forward: [],
  }
}

interface Library {
  spaces: CourseSpace[]
  documents: StudyDocument[]
}

export function findVisit(state: Navigation & Library, direction: Direction) {
  const visits = state[direction]
  for (let index = visits.length - 1; index >= 0; index--) {
    const item = visits[index]
    if (item.view === 'reader' && !item.spaceId && state.spaces.length) continue
    if (item.projectId && !state.spaces.some((space) => space.id === item.projectId)) continue
    if (item.spaceId && !state.spaces.some((space) => space.id === item.spaceId)) continue
    if (item.documentId && !state.documents.some((doc) => doc.id === item.documentId)) continue
    return index
  }
  return -1
}

export function travel(state: Navigation & Library, direction: Direction) {
  const opposite = direction === 'back' ? 'forward' : 'back'
  const index = findVisit(state, direction)
  if (index < 0) return
  return {
    ...activate(state, state[direction][index]),
    [direction]: state[direction].slice(0, index),
    [opposite]: [...state[opposite], snapshot(state)],
  }
}
