import { create } from 'zustand'
import { currentSemester, type SpaceChange, type SpaceOrganizer, type Semester } from '../../../../shared/spaces.ts'
import type { CourseSpace } from '../../../../shared/document.ts'

export const blank: SpaceOrganizer = {
  selection: 'auto', semesters: [], links: [], recent: [], favorites: [],
}

interface State {
  data: SpaceOrganizer
  status: 'loading' | 'ready' | 'error'
  pending: number
  error?: string
  dialog?: 'terms' | { spaceId: string }
}

export const useOrganizer = create<State>(() => ({ data: blank, status: 'loading', pending: 0 }))

// Apply snapshots in order, including reloads after library creates/deletes.
let queue = Promise.resolve()
export function organize(change?: SpaceChange) {
  const edit = change && change.action !== 'visit'
  if (edit) useOrganizer.setState((s) => ({ pending: s.pending + 1, error: undefined }))
  if (!change && useOrganizer.getState().status === 'error') useOrganizer.setState({ status: 'loading' })
  const result = queue.then(async () => {
    try {
      const response = change
        ? await window.sova.invoke('spaces.organize', change)
        : await window.sova.invoke('spaces.organizer')
      if (!response.ok || !Array.isArray(response.data?.semesters)) throw new Error()
      useOrganizer.setState({ data: response.data, status: 'ready', error: undefined })
      return true
    } catch {
      if (!change) useOrganizer.setState({ status: 'error' })
      else useOrganizer.setState({ error: change.action === 'visit' ? '最近访问未能保存' : '更改未保存，请重试' })
      return false
    } finally {
      if (edit) useOrganizer.setState((s) => ({ pending: s.pending - 1 }))
    }
  })
  queue = result.then(() => {})
  return result
}

export function termLabel(term: Semester) {
  return term.name + ' · ' + term.startsOn.replaceAll('-', '/')
}

export function organizeList(spaces: CourseSpace[], data: SpaceOrganizer, day: string) {
  const { selection, semesters, links } = data
  const suggested = currentSemester(semesters, day)
  const selected = selection === 'auto' ? suggested
    : typeof selection === 'object' ? semesters.find((t) => t.id === selection.semesterId) : undefined
  const assigned = new Map<string, Set<string>>()
  for (const { spaceId, semesterId } of links) {
    if (!assigned.has(spaceId)) assigned.set(spaceId, new Set())
    assigned.get(spaceId)!.add(semesterId)
  }
  const visible = selected ? spaces.filter((s) => assigned.get(s.id)?.has(selected.id))
    : selection === 'unassigned' ? spaces.filter((s) => !assigned.has(s.id)) : spaces
  const byId = new Map(spaces.map((s) => [s.id, s]))
  const lookup = (id: string) => byId.get(id) ?? []
  return {
    selected, suggested, visible, assigned,
    favorites: data.favorites.flatMap(lookup),
    recent: data.recent.flatMap((r) => lookup(r.spaceId)),
  }
}
