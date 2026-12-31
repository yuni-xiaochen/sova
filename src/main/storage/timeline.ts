import type Database from 'better-sqlite3'
import type { CreateCardRequest, ListCardsRequest, UpdateCardRequest } from '../../shared/ipc.ts'
import type { CalendarQuery, HomeSnapshot, TimelineItem, TimelinePage, TimelineQuery } from '../../shared/timeline.ts'
import { hasPersonalTag, personalTags } from '../../shared/personal-entries.ts'
import { validDay } from '../../shared/spaces.ts'
import { invalid } from '../ipc/result.ts'
import { mapCard, parseStringArray, SPACE_CATEGORIES, type CardRow } from './repository-helpers.ts'

type DB = Database.Database

export const joinedCards = `SELECT c.*, d.day, d.kind, d.inferred, d.milestone, d.completed_at
  FROM cards c LEFT JOIN card_dates d ON d.card_id = c.id`

export function listDatedCards(db: DB, input: ListCardsRequest & { day?: string }) {
  const where: string[] = []
  const params: string[] = []
  if (input.documentId !== undefined) {
    if (typeof input.documentId !== 'string' || !input.documentId) invalid()
    where.push('c.source_document_id = ?')
    params.push(input.documentId)
  }
  if (input.tag !== undefined) {
    if (typeof input.tag !== 'string' || !input.tag) invalid()
    where.push('EXISTS (SELECT 1 FROM card_tags t WHERE t.card_id = c.id AND t.tag = ?)')
    params.push(input.tag)
  }
  if (input.day !== undefined) {
    if (!validDay(input.day)) invalid()
    where.push('d.day = ?')
    params.push(input.day)
  }
  const clause = where.length ? ' WHERE ' + where.join(' AND ') : ''
  return db.prepare<unknown[], CardRow>(joinedCards + clause + ' ORDER BY c.created_at, c.rowid')
    .all(...params).map(mapCard)
}

// The caller owns the card transaction, including tags, FTS, links and event metadata.
export function writeDate(db: DB, id: string, input: CreateCardRequest | UpdateCardRequest,
  tags: string[], sourceId: string | null, now: string, old?: CardRow) {
  const change = input.event
  const detached = old?.kind === 'knowledge' && hasPersonalTag(parseStringArray(old.tags_json))
  const kind = sourceId || detached ? 'knowledge' : tags.includes(personalTags.goal) ? 'goal'
    : tags.includes(personalTags.journal) ? 'journal' : 'knowledge'
  if (change && (kind === 'knowledge' || (change.day !== undefined && !validDay(change.day)) ||
    (change.milestone !== undefined && typeof change.milestone !== 'boolean'))) invalid()
  const keep = old && old.kind !== 'knowledge' && kind !== 'knowledge'
  const day = change?.day ?? (keep ? old.day : undefined)
  const done = kind === 'goal' && tags.includes('sova:done')
  const wasDone = old?.kind === 'goal' && parseStringArray(old.tags_json).includes('sova:done')
  const completion = done ? (wasDone ? old.completed_at ?? null : now) : null
  const milestone = change?.milestone ?? (keep && old.milestone)
  db.prepare(`INSERT INTO card_dates(card_id, day, kind, inferred, milestone, done, completed_at)
    VALUES (?, coalesce(?, date(?, 'localtime')), ?, ?, ?, ?, ?)
    ON CONFLICT(card_id) DO UPDATE SET day=excluded.day, kind=excluded.kind,
    inferred=excluded.inferred, milestone=excluded.milestone, done=excluded.done, completed_at=excluded.completed_at`)
    .run(id, day ?? null, old?.created_at ?? now, kind, change?.day ? 0 : keep ? old.inferred ?? 0 : 0,
      milestone ? 1 : 0, done ? 1 : 0, completion)
}

function filters(input: TimelineQuery, personal: boolean) {
  const where = personal ? ["d.kind != 'knowledge'"] : []
  const args: string[] = []
  if (input.from && input.to && input.from > input.to) invalid()
  if (input.from) { where.push('d.day >= ?'); args.push(input.from) }
  if (input.to) { where.push('d.day <= ?'); args.push(input.to) }
  if (input.milestonesOnly) where.push('d.milestone = 1')
  for (const tag of [input.area && 'sova:area:' + input.area, input.spaceId && 'sova:space:' + input.spaceId]) {
    if (!tag) continue
    where.push('EXISTS(SELECT 1 FROM card_tags t WHERE t.card_id=d.card_id AND t.tag=?)')
    args.push(tag)
  }
  if (input.cursor) {
    where.push('(d.day, d.card_id) < (?, ?)')
    args.push(input.cursor.day, input.cursor.id)
  }
  return { clause: where.join(' AND '), args }
}

export function calendar(db: DB, input: CalendarQuery) {
  const { clause, args } = filters(input, !!input.personalOnly)
  return db.prepare<unknown[], { day: string }>(
    'SELECT DISTINCT d.day FROM card_dates d WHERE ' + clause + ' ORDER BY d.day',
  ).all(...args).map((row) => row.day)
}

interface Summary {
  id: string
  title: string
  createdAt: string
  kind: TimelineItem['kind']
  day: string
  done: number
  milestone: number
  inferred: number
  completedAt: string | null
  tags: string
}

function summaries(db: DB, clause: string, args: string[], limit: number): TimelineItem[] {
  const rows = db.prepare<unknown[], Summary>(`
    SELECT d.card_id AS id, d.day, d.kind, d.done, d.milestone, d.inferred, d.completed_at AS completedAt,
      c.title, c.tags_json AS tags, c.created_at AS createdAt
    FROM card_dates d JOIN cards c ON c.id=d.card_id
    WHERE ${clause} ORDER BY d.day DESC, d.card_id DESC LIMIT ?`).all(...args, limit)
  return rows.map(({ tags, done, milestone, inferred, completedAt, ...item }) => {
    const labels = parseStringArray(tags)
    const area = SPACE_CATEGORIES.find((value) => labels.includes('sova:area:' + value))
    const spaceId = labels.find((label) => label.startsWith('sova:space:'))?.slice('sova:space:'.length)
    return { ...item, done: !!done, inferred: !!inferred, milestone: !!milestone,
      ...(area && { area }), ...(spaceId && { spaceId }), ...(completedAt && { completedAt }) }
  })
}

export function timeline(db: DB, input: TimelineQuery): TimelinePage {
  const limit = input.limit ?? 60
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) invalid()
  const { clause, args } = filters(input, true)
  const items = summaries(db, clause, args, limit + 1)
  if (items.length <= limit) return { items }
  items.pop()
  const { day, id } = items[limit - 1]
  return { items, next: { day, id } }
}

export function home(db: DB, { day }: { day: string }): HomeSnapshot {
  if (!validDay(day)) invalid()
  const counts = db.prepare<[string], { goalCount: number; noteCount: number; total: number }>(`
    SELECT (SELECT count(*) FROM card_dates WHERE kind='goal' AND done=0) AS goalCount,
      (SELECT count(*) FROM card_dates WHERE day=? AND kind!='goal') AS noteCount,
      (SELECT count(*) FROM card_dates) AS total`).get(day)!
  // Cap the workbench payload at three goals, five notes and one previous item.
  const cards = db.prepare<[string, string], CardRow>(joinedCards + `
    WHERE c.id IN (
      SELECT card_id FROM (SELECT card_id FROM card_dates WHERE kind='goal' AND done=0
        ORDER BY day DESC, card_id DESC LIMIT 3)
      UNION ALL SELECT card_id FROM (SELECT card_id FROM card_dates x JOIN cards y ON y.id=x.card_id
        WHERE x.day=? AND x.kind!='goal' ORDER BY y.created_at DESC, y.rowid DESC LIMIT 5)
      UNION ALL SELECT card_id FROM (SELECT card_id FROM card_dates WHERE day<? AND kind!='goal'
        ORDER BY day DESC, card_id DESC LIMIT 1)
    ) ORDER BY c.created_at, c.rowid`).all(day, day).map(mapCard)
  const [memory] = summaries(db, "d.kind!='knowledge' AND substr(d.day,6)=? AND d.day<?",
    [day.slice(5), day], 1)
  return { cards, goalCount: counts.goalCount, noteCount: counts.noteCount, hasCards: counts.total > 0, memory }
}
