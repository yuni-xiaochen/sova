import type { CourseSpace } from './document.ts'
import type { EventMetadata, KnowledgeCard } from './knowledge.ts'

/** Local civil dates stay YYYY-MM-DD. Completion is an instant, never inferred. */
export interface EventChange {
  day?: string
  milestone?: boolean
}

export interface TimelineItem extends EventMetadata {
  id: string
  kind: 'journal' | 'goal'
  title: string
  createdAt: string
  done: boolean
  area?: CourseSpace['category']
  spaceId?: string
}

export type TimelineCursor = Pick<TimelineItem, 'day' | 'id'>

export interface CalendarQuery {
  from: string
  to: string
  area?: CourseSpace['category']
  personalOnly?: boolean
  spaceId?: string
  milestonesOnly?: boolean
}

export interface TimelineQuery extends Partial<Omit<CalendarQuery, 'personalOnly'>> {
  cursor?: TimelineCursor
  limit?: number
}

export interface TimelinePage {
  items: TimelineItem[]
  next?: TimelineCursor
}

export interface HomeSnapshot {
  cards: KnowledgeCard[]
  goalCount: number
  noteCount: number
  hasCards: boolean
  memory?: TimelineItem
}
