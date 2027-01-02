import type { CourseSpace, KnowledgeCard, StudyDocument } from '../../../../shared/index.ts'
import { personalTags } from '../../../../shared/personal-entries.ts'

export type Area = CourseSpace['category']
export type EntryKind = 'goal' | 'journal' | 'knowledge'
export type Destination = 'today' | 'overview' | 'goals' | 'completed' | 'journal' | 'knowledge' | 'reader' | 'search' | 'spaces' | 'space' | 'portfolio'
export type Editor = { kind: EntryKind; day?: string; card?: KnowledgeCard; area?: Area; template?: string; projectId?: string }

export const areas: Record<Area, string> = {
  course: '课程学习',
  research: '科研项目',
  exam: '语言考证',
  career: '实习求职',
  interest: '校园实践',
}

export const areaKeys = Object.keys(areas) as Area[]

export const titles: Record<Destination, string> = {
  today: '今天',
  overview: '生涯总览',
  goals: '我的目标',
  completed: '我的目标',
  journal: '成长时间线',
  portfolio: '成果库',
  knowledge: '知识库',
  reader: '资料阅读',
  search: '搜索',
  spaces: '个人空间',
  space: '空间主页',
}

// Only explicitly marked, source-free cards belong to the personal journal.
// Leave ordinary user tags, PDF sources and related cards intact when editing.
const { goal, journal } = personalTags
const done = 'sova:done'
const areaTag = (area: Area) => 'sova:area:' + area

export function entryKind(card: KnowledgeCard): EntryKind {
  if (card.event === null) return 'knowledge'
  if (!card.source && card.tags?.includes(goal)) return 'goal'
  if (!card.source && card.tags?.includes(journal)) return 'journal'
  return 'knowledge'
}

export function isComplete(card: KnowledgeCard) {
  return entryKind(card) === 'goal' && card.tags.includes(done)
}

export function toggleStatus(card: KnowledgeCard) {
  return isComplete(card) ? card.tags.filter((tag) => tag !== done) : [...card.tags, done]
}

const spaceTag = 'sova:space:'
export function entryTags(kind: EntryKind, area?: Area, current: string[] = [], projectId?: string) {
  if (kind === 'knowledge') return current
  // An unavailable library cannot resolve the owner. Only an explicit empty selection detaches it.
  const other = current.filter((tag) =>
    tag !== goal && tag !== journal && (projectId === undefined || !tag.startsWith(spaceTag)) &&
    !areaKeys.some((key) => tag === areaTag(key)),
  )
  return [...other, kind === 'goal' ? goal : journal, ...(area ? [areaTag(area)] : []),
    ...(projectId ? [spaceTag + projectId] : [])]
}

export function mapEntries(cards: KnowledgeCard[], spaces: CourseSpace[], docs: StudyDocument[]) {
  const categories = new Map(spaces.map((space) => [space.id, space.category]))
  const sources = new Map(docs.map((doc) => [doc.id, doc.spaceId]))
  return cards.map((card) => {
    const kind = entryKind(card)
    const owner = card.source ? sources.get(card.source.documentId)
      : kind !== 'knowledge' ? card.tags.find((tag) => tag.startsWith(spaceTag))?.slice(spaceTag.length) : undefined
    const projectId = owner && categories.has(owner) ? owner : undefined
    return {
      card, kind, projectId,
      area: card.source ? (projectId ? categories.get(projectId) : undefined)
        : areaKeys.find((key) => card.tags?.includes(areaTag(key))),
      day: kind !== 'knowledge' && card.event ? card.event.day : localDay(new Date(card.createdAt)),
    }
  }).reverse()
}

export type Entry = ReturnType<typeof mapEntries>[number]

export function localDay(date: Date) {
  if (!Number.isFinite(date.getTime())) return ''
  const digit = (n: number) => String(n).padStart(2, '0')
  return [date.getFullYear(), digit(date.getMonth() + 1), digit(date.getDate())].join('-')
}

export function monthDays(year: number, month: number) {
  const offset = (new Date(year, month, 1).getDay() + 6) % 7
  const count = new Date(year, month + 1, 0).getDate()
  return Array.from({ length: Math.ceil((offset + count) / 7) * 7 }, (_, i) =>
    new Date(year, month, 1 + i - offset),
  )
}
