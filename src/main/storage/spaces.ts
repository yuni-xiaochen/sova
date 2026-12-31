import { randomUUID } from 'node:crypto'
import type Database from 'better-sqlite3'
import { validDay, type Semester, type SpaceChange, type SpaceOrganizer } from '../../shared/spaces.ts'
import { invalid, RequestError } from '../ipc/result.ts'
import type { CreateSpaceRequest } from '../../shared/ipc.ts'
import { mapSpace, SPACE_CATEGORIES, type SpaceRow } from './repository-helpers.ts'

type DB = Database.Database

export function readOrganizer(db: DB): SpaceOrganizer {
  const selected = db.prepare<[], { mode: 'auto' | 'all' | 'unassigned'; semester_id: string | null }>(
    'SELECT mode, semester_id FROM semester_selection WHERE id=1',
  ).get()
  return {
    selection: selected?.semester_id ? { semesterId: selected.semester_id } : selected?.mode ?? 'auto',
    semesters: db.prepare<[], Semester>(
      'SELECT id,name,starts_on AS startsOn,ends_on AS endsOn FROM semesters ORDER BY starts_on DESC,rowid DESC',
    ).all(),
    links: db.prepare<[], SpaceOrganizer['links'][number]>(
      'SELECT space_id AS spaceId, semester_id AS semesterId FROM space_semesters',
    ).all(),
    favorites: db.prepare<[], { space_id: string }>(
      'SELECT space_id FROM favorite_spaces ORDER BY rowid DESC',
    ).all().map((row) => row.space_id),
    recent: db.prepare<[], { space_id: string; document_id: string | null }>(
      'SELECT space_id, document_id FROM recent_spaces ORDER BY seq DESC',
    ).all().map((row) => ({
      spaceId: row.space_id, ...(row.document_id ? { documentId: row.document_id } : {}),
    })),
  }
}

function requireSemester(db: DB, id: string) {
  if (!db.prepare('SELECT 1 FROM semesters WHERE id=?').get(id))
    throw new RequestError({ code: 'NOT_FOUND', message: 'Semester not found' })
}

// Always called inside a transaction. Legacy spaces.semester is an independent, verbatim hint.
function setSemesters(db: DB, spaceId: string, ids: string[]) {
  db.prepare('DELETE FROM space_semesters WHERE space_id=?').run(spaceId)
  const insert = db.prepare('INSERT INTO space_semesters (space_id,semester_id) VALUES (?,?)')
  for (const id of new Set(ids)) {
    requireSemester(db, id)
    insert.run(spaceId, id)
  }
}

export function insertSpace(db: DB, input: CreateSpaceRequest) {
  if (typeof input.name !== 'string' || !input.name.trim()) invalid()
  if (!SPACE_CATEGORIES.includes(input.category)) invalid()
  const id = randomUUID()
  const now = new Date().toISOString()
  return db.transaction(() => {
    const row = db.prepare<unknown[], SpaceRow>(
      `INSERT INTO spaces (id, name, category, semester, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?) RETURNING *`,
    ).get(id, input.name.trim(), input.category, input.semester?.trim() || null, now, now)
    if (input.semesterId !== undefined) setSemesters(db, id, [input.semesterId])
    return mapSpace(row!)
  })()
}

export function changeSpaces(db: DB, change: SpaceChange) {
  if ('spaceId' in change && !db.prepare('SELECT 1 FROM spaces WHERE id=?').get(change.spaceId))
    throw new RequestError({ code: 'NOT_FOUND', message: 'Space not found' })

  switch (change.action) {
    case 'saveSemester': {
      const { name, startsOn, endsOn, id } = change
      if (!name.trim() || name.trim().length > 40 || !validDay(startsOn) ||
        !validDay(endsOn) || startsOn > endsOn) invalid()
      if (id !== undefined) {
        requireSemester(db, id)
        db.prepare('UPDATE semesters SET name=?, starts_on=?, ends_on=? WHERE id=?')
          .run(name.trim(), startsOn, endsOn, id)
      } else {
        db.prepare('INSERT INTO semesters (id,name,starts_on,ends_on) VALUES (?,?,?,?)')
          .run(randomUUID(), name.trim(), startsOn, endsOn)
      }
      break
    }
    case 'deleteSemester':
      requireSemester(db, change.semesterId)
      db.prepare('DELETE FROM semesters WHERE id=?').run(change.semesterId)
      break
    case 'select': {
      const choice = change.selection
      if (typeof choice === 'object') requireSemester(db, choice.semesterId)
      // A removed manual selection falls back to all spaces, never a different term.
      db.prepare('INSERT OR REPLACE INTO semester_selection (id,mode,semester_id) VALUES (1,?,?)')
        .run(typeof choice === 'string' ? choice : 'all', typeof choice === 'object' ? choice.semesterId : null)
      break
    }
    case 'assign':
      setSemesters(db, change.spaceId, change.semesterIds)
      break
    case 'favorite':
      db.prepare(change.value
        ? 'INSERT OR IGNORE INTO favorite_spaces (space_id) VALUES (?)'
        : 'DELETE FROM favorite_spaces WHERE space_id=?').run(change.spaceId)
      break
    case 'visit': {
      const { spaceId, documentId } = change
      if (documentId !== undefined && !db.prepare('SELECT 1 FROM documents WHERE id=? AND space_id=?')
        .get(documentId, spaceId)) invalid()
      db.prepare(`INSERT OR REPLACE INTO recent_spaces (space_id,document_id)
        VALUES (?,coalesce(?,(SELECT document_id FROM recent_spaces WHERE space_id=?)))`)
        .run(spaceId, documentId ?? null, spaceId)
      db.prepare('DELETE FROM recent_spaces WHERE seq IN (SELECT seq FROM recent_spaces ORDER BY seq DESC LIMIT -1 OFFSET 20)').run()
      break
    }
    case 'clearRecent':
      db.prepare('DELETE FROM recent_spaces').run()
      break
    default:
      invalid()
  }
}
