import type Database from 'better-sqlite3'
import type { ListCardsRequest } from '../../shared/ipc.ts'
import type { KnowledgeCard } from '../../shared/knowledge.ts'
import { invalid } from '../ipc/result.ts'
import {
  cleanSnippet,
  escapeLike,
  ftsPhrase,
  mapCard,
  plainSnippet,
  type CardRow,
} from './repository-helpers.ts'

const MAX_QUERY_CHARS = 500
const MAX_QUERY_TERMS = 32

function charLength(value: string) {
  return Array.from(value).length
}

function filterClauses(
  input: ListCardsRequest,
  where: string[],
  params: unknown[],
  alias: string,
) {
  if (input.documentId !== undefined) {
    if (typeof input.documentId !== 'string' || !input.documentId) invalid()
    where.push(`${alias}.source_document_id = ?`)
    params.push(input.documentId)
  }
  if (input.tag !== undefined) {
    if (typeof input.tag !== 'string' || !input.tag) invalid()
    where.push(
      `EXISTS (SELECT 1 FROM card_tags t WHERE t.card_id = ${alias}.id AND t.tag = ?)`,
    )
    params.push(input.tag)
  }
}

function likeClause(term: string, where: string[], params: unknown[]) {
  const pattern = `%${escapeLike(term)}%`
  where.push(
    `(c.title LIKE ? ESCAPE '\\' OR c.body LIKE ? ESCAPE '\\' OR c.tags_text LIKE ? ESCAPE '\\')`,
  )
  params.push(pattern, pattern, pattern)
}

export function searchCardsInDb(
  db: Database.Database,
  input: ListCardsRequest & { query: string; limit?: number },
): { card: KnowledgeCard; snippet?: string }[] {
  if (typeof input.query !== 'string') invalid()
  if (input.query.includes('\u0000') || charLength(input.query) > MAX_QUERY_CHARS) invalid()
  if (input.limit !== undefined && (!Number.isInteger(input.limit) || input.limit < 1)) invalid()
  if (input.documentId !== undefined) {
    if (typeof input.documentId !== 'string' || !input.documentId) invalid()
  }
  if (input.tag !== undefined) {
    if (typeof input.tag !== 'string' || !input.tag) invalid()
  }
  const terms = input.query.trim().split(/\s+/u).filter(Boolean)
  if (terms.length > MAX_QUERY_TERMS) invalid()
  const limit = input.limit ?? -1

  if (terms.length === 0) {
    const where: string[] = []
    const params: unknown[] = []
    filterClauses(input, where, params, 'c')
    params.push(limit)
    const clause = where.length ? `WHERE ${where.join(' AND ')}` : ''
    const rows = db
      .prepare<unknown[], CardRow>(
        `SELECT c.* FROM cards c ${clause} ORDER BY c.created_at ASC, c.rowid ASC LIMIT ?`,
      )
      .all(...params)
    return rows.map((row) => ({ card: mapCard(row) }))
  }

  const longTerms = terms.filter((term) => charLength(term) >= 3)
  const shortTerms = terms.filter((term) => charLength(term) < 3)

  if (longTerms.length > 0) {
    const where = ['cards_fts MATCH ?']
    const params: unknown[] = [longTerms.map(ftsPhrase).join(' ')]
    for (const term of shortTerms) likeClause(term, where, params)
    filterClauses(input, where, params, 'c')
    params.push(limit)
    const rows = db
      .prepare<unknown[], CardRow & { snip: string | null }>(
        `SELECT c.*, snippet(cards_fts, -1, '', '', '…', 24) AS snip
         FROM cards_fts
         JOIN cards c ON c.rowid = cards_fts.rowid
         WHERE ${where.join(' AND ')}
         ORDER BY bm25(cards_fts, 4.0, 1.0, 2.0) ASC
         LIMIT ?`,
      )
      .all(...params)
    return rows.map((row) => {
      const card = mapCard(row)
      return { card, snippet: cleanSnippet(row.snip) ?? plainSnippet(card, terms) }
    })
  }

  const where: string[] = []
  const params: unknown[] = []
  for (const term of shortTerms) likeClause(term, where, params)
  filterClauses(input, where, params, 'c')
  params.push(limit)
  const rows = db
    .prepare<unknown[], CardRow>(
      `SELECT c.* FROM cards c
       WHERE ${where.join(' AND ')}
       ORDER BY c.created_at ASC, c.rowid ASC
       LIMIT ?`,
    )
    .all(...params)
  return rows.map((row) => {
    const card = mapCard(row)
    return { card, snippet: plainSnippet(card, terms) }
  })
}
