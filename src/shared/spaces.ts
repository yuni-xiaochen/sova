export interface Semester {
  id: string
  name: string
  startsOn: string
  endsOn: string
}

// A manual selection never changes when today's date changes.
export type SemesterSelection = 'auto' | 'all' | 'unassigned' | { semesterId: string }

export interface SpaceOrganizer {
  semesters: Semester[]
  selection: SemesterSelection
  links: { spaceId: string; semesterId: string }[]
  favorites: string[]
  recent: { spaceId: string; documentId?: string }[]
}

export type SpaceChange =
  | ({ action: 'saveSemester'; id?: string } & Omit<Semester, 'id'>)
  | { action: 'deleteSemester'; semesterId: string }
  | { action: 'select'; selection: SemesterSelection }
  | { action: 'assign'; spaceId: string; semesterIds: string[] }
  | { action: 'favorite'; spaceId: string; value: boolean }
  | { action: 'visit'; spaceId: string; documentId?: string }
  | { action: 'clearRecent' }

export function validDay(day: string) {
  if (!/^\d{4}-\d\d-\d\d$/.test(day) || day.startsWith('0000')) return false
  const time = Date.parse(day + 'T00:00:00Z')
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === day
}

export function currentSemester(semesters: Semester[], today: string) {
  // Do not guess when user-defined intervals overlap.
  const matches = semesters.filter((item) => item.startsOn <= today && today <= item.endsOn)
  return matches.length === 1 ? matches[0] : undefined
}
