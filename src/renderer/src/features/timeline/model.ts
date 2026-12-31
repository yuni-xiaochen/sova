import type { CalendarQuery, Semester, TimelineItem } from '../../../../shared/index.ts'
import type { Navigation } from '../shell/navigation.ts'

export function timelineRange(semesters: Semester[], filter?: Navigation['timelineFilter']) {
  const term = semesters.find((s) => s.id === filter?.semesterId)
  const range: Partial<CalendarQuery> = {
    ...(term && { from: term.startsOn, to: term.endsOn }),
    ...(filter?.spaceId && { spaceId: filter.spaceId }),
    ...(filter?.milestonesOnly && { milestonesOnly: true }),
  }
  return range
}

export interface EventRow {
  item: TimelineItem
  top: number
  header?: { month: string; term: string }
}

export const rowHeight = 72
export const headingHeight = 52

export function layout(items: TimelineItem[], semesters: Semester[]) {
  let previous = ''
  let height = 0
  const rows = items.map((item): EventRow => {
    const month = item.day.slice(0, 7)
    const matches = semesters.filter((s) => item.day >= s.startsOn && item.day <= s.endsOn)
    const key = month + '/' + matches.map((s) => s.id).join(',')
    const header = key === previous ? undefined : {
      month: month ? Number(month.slice(0, 4)) + ' 年 ' + Number(month.slice(5)) + ' 月' : '日期未知',
      term: matches.map((s) => s.name).join(' · '),
    }
    const top = height
    height += rowHeight + (header ? headingHeight : 0)
    previous = key
    return { item, header, top }
  })
  return { rows, height }
}

// Locate the viewport by offset, even when semester boundaries split a month.
export function windowRange(rows: EventRow[], offset: number, height: number) {
  let lo = 0
  let hi = rows.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (rows[mid].top < offset) lo = mid + 1
    else hi = mid
  }
  return [Math.max(0, lo - 6), Math.min(rows.length, lo + Math.ceil(height / rowHeight) + 6)] as const
}
