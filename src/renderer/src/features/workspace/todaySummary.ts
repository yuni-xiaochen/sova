import type { StudyDocument } from '../../../../shared/index.ts'
import { isComplete, type Entry } from './entries.ts'

// cards.list is chronological. mapEntries already projects newest first.
export function todaySummary(entries: Entry[], documents: StudyDocument[], day: string, selected?: string) {
  const goals: Entry[] = []
  const notes: Entry[] = []
  let previous: Entry | undefined
  for (const entry of entries) {
    if (entry.kind === 'goal') {
      if (!isComplete(entry.card)) goals.push(entry)
    } else if (entry.day === day) {
      notes.push(entry)
    } else if (!previous) {
      previous = entry
    }
  }
  const doc = documents.find((item) => item.id === selected) ??
    documents.reduce<StudyDocument | undefined>(
      (latest, item) => !latest || item.updatedAt > latest.updatedAt ? item : latest, undefined,
    )
  return {
    empty: entries.length === 0 && documents.length === 0,
    goals: goals.slice(0, 3),
    goalCount: goals.length,
    notes: notes.slice(0, 5),
    noteCount: notes.length,
    doc,
    previous: doc ? undefined : previous,
  }
}
