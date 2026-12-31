import { randomUUID } from 'node:crypto'
import type Database from 'better-sqlite3'
import type { CreateHighlightRequest, UpdateDocumentProgressRequest } from '../../shared/ipc.ts'
import { validAnchorDetails, validPageCount, validRects } from '../ipc/validation.ts'
import type { Highlight, HighlightColor } from '../../shared/annotation.ts'
import type { CourseSpace, DocumentAnchor, StudyDocument } from '../../shared/document.ts'
import type { CardSourceRef, KnowledgeCard } from '../../shared/knowledge.ts'
import { invalid } from '../ipc/result.ts'

export const SPACE_CATEGORIES = ['course', 'research', 'exam', 'interest', 'career'] as const
export const HIGHLIGHT_COLORS: HighlightColor[] = ['yellow', 'indigo', 'green', 'rose']

export interface SpaceRow {
  id: string
  name: string
  category: CourseSpace['category']
  semester: string | null
  created_at: string
  updated_at: string
}

export interface DocumentRow {
  id: string
  space_id: string
  title: string
  kind: StudyDocument['kind']
  file_path: string
  content_hash: string
  page_count: number
  last_read_page: number
  tags_json: string
  created_at: string
  updated_at: string
}

export interface HighlightRow {
  id: string
  document_id: string
  page: number
  exact_quote: string
  prefix: string | null
  suffix: string | null
  start_offset: number | null
  end_offset: number | null
  rects_json: string | null
  color: HighlightColor
  note: string | null
  linked_card_id: string | null
  created_at: string
  updated_at: string
}

export interface CardRow {
  day?: string
  kind?: 'knowledge' | 'journal' | 'goal'
  milestone?: number
  inferred?: number
  completed_at?: string | null
  id: string
  title: string
  body: string
  tags_json: string
  tags_text: string
  source_document_id: string | null
  source_document_title: string | null
  source_page: number | null
  source_quote: string | null
  source_anchor_json: string | null
  source_highlight_id: string | null
  related_card_ids_json: string
  created_at: string
  updated_at: string
}

export interface SourceColumns {
  documentId: string | null
  documentTitle: string | null
  page: number | null
  quote: string | null
  anchorJson: string | null
  highlightId: string | null
}

export function parseStringArray(raw: string): string[] {
  try {
    const parsed: unknown = JSON.parse(raw)
    return Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === 'string')
      : []
  } catch {
    return []
  }
}

export function normalizeTags(input: string[] | undefined): string[] {
  if (input === undefined) return []
  if (!Array.isArray(input)) invalid()
  const tags: string[] = []
  for (const tag of input) {
    if (typeof tag !== 'string' || !tag.trim()) invalid()
    const trimmed = tag.trim()
    if (!tags.includes(trimmed)) tags.push(trimmed)
  }
  return tags
}

export function normalizeRelatedIds(input: string[] | undefined, selfId?: string): string[] {
  if (input === undefined) return []
  if (!Array.isArray(input)) invalid()
  const ids: string[] = []
  for (const id of input) {
    if (typeof id !== 'string' || !id.trim()) invalid()
    if (id === selfId || ids.includes(id)) continue
    ids.push(id)
  }
  return ids
}

export function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, '\\$&')
}

export function ftsPhrase(term: string): string {
  return `"${term.replaceAll('"', '""')}"`
}

export function plainSnippet(card: KnowledgeCard, terms: string[], maxLength = 80): string {
  const source = card.body.trim() || card.title
  const lower = source.toLowerCase()
  let index = -1
  for (const term of terms) {
    const at = lower.indexOf(term.toLowerCase())
    if (at >= 0 && (index < 0 || at < index)) index = at
  }
  if (index < 0) {
    const head = source.slice(0, maxLength).trim()
    return source.length > maxLength ? head + '…' : head
  }
  const start = Math.max(0, index - 24)
  const end = Math.min(source.length, start + maxLength)
  const body = source.slice(start, end).replace(/\s+/g, ' ').trim()
  return (start > 0 ? '…' : '') + body + (end < source.length ? '…' : '')
}

export function cleanSnippet(value: string | null): string | undefined {
  if (!value) return undefined
  const cleaned = value.replace(/\s+/g, ' ').trim()
  return cleaned || undefined
}

export function isUniqueHashViolation(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false
  if ('code' in error && typeof error.code === 'string') {
    if (
      error.code === 'SQLITE_CONSTRAINT_UNIQUE' ||
      error.code === 'SQLITE_CONSTRAINT_PRIMARYKEY'
    ) {
      return true
    }
  }
  return (
    'message' in error &&
    typeof error.message === 'string' &&
    error.message.includes('content_hash')
  )
}

export function mapSpace(row: SpaceRow): CourseSpace {
  const space: CourseSpace = {
    id: row.id,
    name: row.name,
    category: row.category,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
  if (row.semester !== null) space.semester = row.semester
  return space
}

export function mapDocument(row: DocumentRow): StudyDocument {
  return {
    id: row.id,
    spaceId: row.space_id,
    title: row.title,
    kind: row.kind,
    filePath: row.file_path,
    contentHash: row.content_hash,
    pageCount: row.page_count,
    lastReadPage: row.last_read_page,
    tags: parseStringArray(row.tags_json),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

export function mapHighlight(row: HighlightRow): Highlight {
  const anchor: DocumentAnchor = {
    documentId: row.document_id,
    page: row.page,
    exactQuote: row.exact_quote,
  }
  if (row.prefix !== null) anchor.prefix = row.prefix
  if (row.suffix !== null) anchor.suffix = row.suffix
  if (row.start_offset !== null) anchor.startOffset = row.start_offset
  if (row.end_offset !== null) anchor.endOffset = row.end_offset
  if (row.rects_json) {
    try {
      const rects: unknown = JSON.parse(row.rects_json)
      if (validRects(rects)) anchor.rects = rects
    } catch {
      // Older or damaged geometry still has the text anchor.
    }
  }
  const highlight: Highlight = {
    id: row.id,
    anchor,
    color: row.color,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
  if (row.note !== null) highlight.note = row.note
  if (row.linked_card_id !== null) highlight.linkedCardId = row.linked_card_id
  return highlight
}

export function mapCard(row: CardRow): KnowledgeCard {
  const card: KnowledgeCard = {
    id: row.id,
    title: row.title,
    body: row.body,
    tags: parseStringArray(row.tags_json),
    relatedCardIds: parseStringArray(row.related_card_ids_json),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
  if (row.day !== undefined && row.kind !== 'knowledge') {
    card.event = {
      day: row.day, inferred: !!row.inferred, milestone: !!row.milestone,
      ...(row.completed_at ? { completedAt: row.completed_at } : {}),
    }
  } else if (row.kind === 'knowledge' && !row.source_document_id &&
    (card.tags.includes('sova:journal') || card.tags.includes('sova:goal'))) {
    card.event = null
  }
  if (row.source_document_id !== null) {
    const source: CardSourceRef = {
      documentId: row.source_document_id,
      documentTitle: row.source_document_title ?? '',
      page: row.source_page ?? 1,
    }
    if (row.source_quote !== null) source.quote = row.source_quote
    if (row.source_highlight_id !== null) source.highlightId = row.source_highlight_id
    if (row.source_anchor_json) {
      try {
        const details: unknown = JSON.parse(row.source_anchor_json)
        if (validAnchorDetails(details)) {
          Object.assign(source, details)
          if (source.quote !== undefined) source.exactQuote = source.quote
        }
      } catch {
        // The legacy document, page and quote remain usable.
      }
    }
    card.source = source
  }
  return card
}

export function sourceColumns(source: CardSourceRef | undefined | null): SourceColumns {
  if (!source) {
    return {
      documentId: null,
      documentTitle: null,
      page: null,
      quote: null,
      highlightId: null,
      anchorJson: null,
    }
  }
  const { prefix, suffix, startOffset, endOffset, rects } = source
  const details = { prefix, suffix, startOffset, endOffset, rects }
  if (!validAnchorDetails(details)) invalid()
  const hasAnchor =
    source.exactQuote !== undefined || Object.values(details).some((value) => value !== undefined)
  return {
    anchorJson: hasAnchor ? JSON.stringify(details) : null,
    documentId: source.documentId,
    documentTitle: source.documentTitle,
    page: source.page,
    quote: source.exactQuote ?? source.quote ?? null,
    highlightId: source.highlightId ?? null,
  }
}

export function updateProgress(
  db: Database.Database,
  row: DocumentRow,
  input: UpdateDocumentProgressRequest,
) {
  const { lastReadPage, pageCount } = input
  if (!Number.isSafeInteger(lastReadPage)) invalid()
  if (pageCount === undefined) {
    if (lastReadPage < 1 || lastReadPage > row.page_count) invalid()
  } else if (!validPageCount(pageCount)) invalid()
  const count = pageCount ?? row.page_count
  db.prepare(
    'UPDATE documents SET page_count = ?, last_read_page = ?, updated_at = ? WHERE id = ?',
  ).run(count, Math.max(1, Math.min(lastReadPage, count)), new Date().toISOString(), row.id)
}

export function insertHighlight(db: Database.Database, input: CreateHighlightRequest) {
  const { anchor } = input
  if (anchor.rects !== undefined && !validRects(anchor.rects)) invalid()
  if (typeof anchor.exactQuote !== 'string' || !anchor.exactQuote.trim()) invalid()
  if (!HIGHLIGHT_COLORS.includes(input.color)) invalid()
  if (input.note !== undefined && typeof input.note !== 'string') invalid()
  const id = randomUUID()
  const now = new Date().toISOString()
  db.prepare(
    `INSERT INTO highlights
            (id, document_id, page, exact_quote, prefix, suffix, start_offset, end_offset, rects_json,
             color, note, linked_card_id, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    anchor.documentId,
    anchor.page,
    anchor.exactQuote,
    anchor.prefix ?? null,
    anchor.suffix ?? null,
    anchor.startOffset ?? null,
    anchor.endOffset ?? null,
    anchor.rects ? JSON.stringify(anchor.rects) : null,
    input.color,
    input.note ?? null,
    input.linkedCardId ?? null,
    now,
    now,
  )

  return id
}
