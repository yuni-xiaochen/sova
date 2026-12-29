import type { SpaceChange } from '../../shared/spaces.ts'
import { changeSpaces, readOrganizer, setSemesters } from './spaces.ts'
import { randomUUID } from 'node:crypto'
import type Database from 'better-sqlite3'
import type { Highlight, HighlightColor } from '../../shared/annotation.ts'
import type { CourseSpace, DocumentAnchor, StudyDocument } from '../../shared/document.ts'
import type {
  CreateSpaceRequest,
  ImportPdfRequest,
  ImportPdfResponse,
  ListCardsRequest,
  UpdateDocumentProgressRequest,
} from '../../shared/ipc.ts'
import type { CardSourceRef, KnowledgeCard } from '../../shared/knowledge.ts'
import { invalid, RequestError } from '../ipc/result.ts'
import { matchesDocument } from '../pdf-file.ts'
import { openDatabase } from './migrations.ts'
import { inspectPdf } from './pdf-inspect.ts'
import type { InspectedPdf } from './pdf-inspect.ts'
import { searchCardsInDb } from './repository-search.ts'
import type { SecretCommitOp } from './rpc.ts'
import type { CardRow, DocumentRow, HighlightRow, SpaceRow } from './repository-helpers.ts'
import {
  HIGHLIGHT_COLORS,
  SPACE_CATEGORIES,
  isUniqueHashViolation,
  mapCard,
  mapDocument,
  mapHighlight,
  mapSpace,
  normalizeRelatedIds,
  normalizeTags,
  parseStringArray,
  sourceColumns,
  insertHighlight,
  updateProgress,
} from './repository-helpers.ts'

export function sanitizeStorageError(error: unknown): RequestError {
  if (error instanceof RequestError) return error
  return new RequestError({ code: 'STORAGE_ERROR', message: 'Storage operation failed' })
}

function notFound(message: string) {
  return new RequestError({ code: 'NOT_FOUND', message })
}

export class StorageRepository {
  private readonly db: Database.Database
  private closed = false

  constructor(dbPath: string) {
    this.db = openDatabase(dbPath)
  }

  private run<T>(action: () => T): T {
    try {
      return action()
    } catch (error) {
      throw sanitizeStorageError(error)
    }
  }

  close() {
    if (this.closed) return
    this.closed = true
    try {
      if (this.db.open) this.db.pragma('wal_checkpoint(TRUNCATE)')
    } catch {
      // Best-effort checkpoint before closing the handle.
    }
    try {
      if (this.db.open) this.db.close()
    } catch {
      // Closing an already failed connection is idempotent.
    }
  }

  private getSpaceRow(id: string): SpaceRow | undefined {
    return this.db.prepare<unknown[], SpaceRow>('SELECT * FROM spaces WHERE id = ?').get(id)
  }

  private getDocumentRow(id: string): DocumentRow | undefined {
    return this.db.prepare<unknown[], DocumentRow>('SELECT * FROM documents WHERE id = ?').get(id)
  }

  private getHighlightRow(id: string): HighlightRow | undefined {
    return this.db.prepare<unknown[], HighlightRow>('SELECT * FROM highlights WHERE id = ?').get(id)
  }

  private getCardRow(id: string): CardRow | undefined {
    return this.db.prepare<unknown[], CardRow>('SELECT * FROM cards WHERE id = ?').get(id)
  }

  private findDocumentByHash(contentHash: string): DocumentRow | undefined {
    return this.db
      .prepare<unknown[], DocumentRow>('SELECT * FROM documents WHERE content_hash = ?')
      .get(contentHash)
  }

  private requireCardExists(cardId: string) {
    if (!this.getCardRow(cardId)) throw notFound('Card not found')
  }

  private validateRelatedIds(ids: string[]) {
    for (const id of ids) this.requireCardExists(id)
  }

  private validateSource(source: CardSourceRef) {
    if (!source || typeof source !== 'object') invalid()
    if (typeof source.documentId !== 'string' || !source.documentId) invalid()
    if (typeof source.documentTitle !== 'string' || !source.documentTitle.trim()) invalid()
    const document = this.getDocumentRow(source.documentId)
    if (!document) throw notFound('Document not found')
    if (!Number.isInteger(source.page) || source.page < 1 || source.page > document.page_count) {
      invalid()
    }
    if (source.exactQuote !== undefined && typeof source.exactQuote !== 'string') invalid()
    if (source.quote !== undefined && typeof source.quote !== 'string') invalid()
    if (source.highlightId !== undefined) {
      if (typeof source.highlightId !== 'string' || !source.highlightId) invalid()
      const highlight = this.getHighlightRow(source.highlightId)
      if (!highlight) throw notFound('Highlight not found')
      if (highlight.document_id !== source.documentId || highlight.page !== source.page) invalid()
    }
  }

  private writeCardTags(cardId: string, tags: string[]) {
    this.db.prepare('DELETE FROM card_tags WHERE card_id = ?').run(cardId)
    const insert = this.db.prepare('INSERT INTO card_tags (card_id, tag) VALUES (?, ?)')
    for (const tag of tags) insert.run(cardId, tag)
  }

  private writeCardRelations(cardId: string, relatedIds: string[]) {
    this.db.prepare('DELETE FROM card_relations WHERE card_id = ?').run(cardId)
    const insert = this.db.prepare(
      'INSERT INTO card_relations (card_id, related_card_id) VALUES (?, ?)',
    )
    for (const relatedId of relatedIds) insert.run(cardId, relatedId)
  }

  listSpaces(): CourseSpace[] {
    return this.run(() =>
      this.db
        .prepare<unknown[], SpaceRow>('SELECT * FROM spaces ORDER BY created_at ASC, rowid ASC')
        .all()
        .map((row) => mapSpace(row)),
    )
  }

  spaceOrganizer() {
    return this.run(() => readOrganizer(this.db))
  }

  organizeSpace(change: SpaceChange) {
    return this.run(() => this.db.transaction(() => {
      changeSpaces(this.db, change)
      return readOrganizer(this.db)
    })())
  }

  createSpace(input: CreateSpaceRequest) {
    return this.run(() => this.db.transaction(() => {
      if (typeof input.name !== 'string' || !input.name.trim()) invalid()
      if (!SPACE_CATEGORIES.includes(input.category)) invalid()
      const semester = input.semester?.trim()
      const id = randomUUID()
      const now = new Date().toISOString()
      this.db
        .prepare(
          `INSERT INTO spaces (id, name, category, semester, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .run(id, input.name.trim(), input.category, semester || null, now, now)
      if (input.semesterId !== undefined) setSemesters(this.db, id, [input.semesterId])
      return mapSpace(this.getSpaceRow(id)!)
    })())
  }

  deleteSpace(input: { spaceId: string; cascadeDocuments?: boolean }) {
    return this.run(() => {
      const remove = this.db.transaction(() => {
        const space = this.getSpaceRow(input.spaceId)
        if (!space) throw notFound('Space not found')
        const children = this.db
          .prepare<unknown[], { id: string }>('SELECT id FROM documents WHERE space_id = ?')
          .all(input.spaceId)
        if (children.length > 0 && input.cascadeDocuments !== true) {
          throw new RequestError({ code: 'CONFLICT', message: 'Space contains documents' })
        }
        const deletedDocumentIds = children.map((child) => child.id)
        if (deletedDocumentIds.length > 0) {
          this.db
            .prepare(
              `UPDATE cards
               SET source_document_id = NULL, source_document_title = NULL, source_page = NULL,
                   source_quote = NULL, source_anchor_json = NULL, source_highlight_id = NULL
               WHERE source_document_id IN (SELECT id FROM documents WHERE space_id = ?)`,
            )
            .run(input.spaceId)
          this.db
            .prepare(
              `DELETE FROM highlights
               WHERE document_id IN (SELECT id FROM documents WHERE space_id = ?)`,
            )
            .run(input.spaceId)
          this.db.prepare('DELETE FROM documents WHERE space_id = ?').run(input.spaceId)
        }
        this.db.prepare('DELETE FROM spaces WHERE id = ?').run(input.spaceId)
        return { deletedId: input.spaceId, deletedDocumentIds }
      })
      return remove()
    })
  }

  listDocuments(input: { spaceId?: string }): StudyDocument[] {
    return this.run(() => {
      const rows = input.spaceId
        ? this.db
            .prepare<unknown[], DocumentRow>(
              'SELECT * FROM documents WHERE space_id = ? ORDER BY created_at ASC, rowid ASC',
            )
            .all(input.spaceId)
        : this.db
            .prepare<unknown[], DocumentRow>(
              'SELECT * FROM documents ORDER BY created_at ASC, rowid ASC',
            )
            .all()
      return rows.map((row) => mapDocument(row))
    })
  }

  async importPdf(request: ImportPdfRequest): Promise<ImportPdfResponse> {
    try {
      if (typeof request.spaceId !== 'string' || !request.spaceId) invalid()
      if (!this.getSpaceRow(request.spaceId)) throw notFound('Space not found')
      if (typeof request.filePath !== 'string' || !request.filePath.trim()) invalid()
      const tags = normalizeTags(request.tags)
      const inspected = await inspectPdf(request.filePath)
      const id = randomUUID()
      const now = new Date().toISOString()
      const title = request.title?.trim() || inspected.title
      try {
        const insert = this.db.transaction((): ImportPdfResponse => {
          if (!this.getSpaceRow(request.spaceId)) throw notFound('Space not found')
          const existing = this.findDocumentByHash(inspected.contentHash)
          if (existing) return { document: mapDocument(existing), duplicated: true }
          this.db
            .prepare(
              `INSERT INTO documents
                (id, space_id, title, kind, file_path, content_hash, page_count, last_read_page,
                 tags_json, created_at, updated_at)
               VALUES (?, ?, ?, 'pdf', ?, ?, ?, 1, ?, ?, ?)`,
            )
            .run(
              id,
              request.spaceId,
              title,
              inspected.filePath,
              inspected.contentHash,
              inspected.pageCount,
              JSON.stringify(tags),
              now,
              now,
            )
          return { document: mapDocument(this.getDocumentRow(id)!), duplicated: false }
        })
        const result = insert()
        if (!result.duplicated || result.document.filePath === inspected.filePath) return result
        return await this.repointDuplicate(request.spaceId, result.document, inspected)
      } catch (error) {
        if (isUniqueHashViolation(error)) {
          if (!this.getSpaceRow(request.spaceId)) throw notFound('Space not found')
          const raced = this.findDocumentByHash(inspected.contentHash)
          if (raced) {
            const document = mapDocument(raced)
            if (document.filePath === inspected.filePath) return { document, duplicated: true }
            return await this.repointDuplicate(request.spaceId, document, inspected)
          }
        }
        throw error
      }
    } catch (error) {
      throw sanitizeStorageError(error)
    }
  }

  private async repointDuplicate(
    spaceId: string,
    document: StudyDocument,
    inspected: InspectedPdf,
  ): Promise<ImportPdfResponse> {
    // File checks are async, so keep them outside the synchronous SQLite transaction.
    if (await matchesDocument(document.filePath, inspected.contentHash)) {
      if (!this.getSpaceRow(spaceId)) throw notFound('Space not found')
      return { document, duplicated: true }
    }
    const repoint = this.db.transaction((): StudyDocument => {
      if (!this.getSpaceRow(spaceId)) throw notFound('Space not found')
      this.db
        .prepare('UPDATE documents SET file_path = ?, updated_at = ? WHERE id = ?')
        .run(inspected.filePath, new Date().toISOString(), document.id)
      const updated = this.getDocumentRow(document.id)
      if (!updated) throw notFound('Document not found')
      return mapDocument(updated)
    })
    return { document: repoint(), duplicated: true }
  }

  getDocumentFile(id: string) {
    return this.run(() => {
      const row = this.getDocumentRow(id)
      return row ? { id: row.id, filePath: row.file_path, contentHash: row.content_hash } : null
    })
  }

  updateDocumentProgress(input: UpdateDocumentProgressRequest): StudyDocument {
    return this.run(() => {
      const row = this.getDocumentRow(input.documentId)
      if (!row) throw notFound('Document not found')
      updateProgress(this.db, row, input)
      return mapDocument(this.getDocumentRow(input.documentId)!)
    })
  }

  deleteDocument(input: { documentId: string }) {
    return this.run(() => {
      if (!this.getDocumentRow(input.documentId)) throw notFound('Document not found')
      const remove = this.db.transaction(() => {
        this.db
          .prepare(
            `UPDATE cards
             SET source_document_id = NULL, source_document_title = NULL, source_page = NULL,
                 source_quote = NULL, source_anchor_json = NULL, source_highlight_id = NULL
             WHERE source_document_id = ?`,
          )
          .run(input.documentId)
        this.db.prepare('DELETE FROM highlights WHERE document_id = ?').run(input.documentId)
        this.db.prepare('DELETE FROM documents WHERE id = ?').run(input.documentId)
      })
      remove()
      return { deletedId: input.documentId }
    })
  }

  requirePage(anchor: Pick<DocumentAnchor, 'documentId' | 'page'>): void {
    this.run(() => {
      if (typeof anchor.documentId !== 'string' || !anchor.documentId) invalid()
      const document = this.getDocumentRow(anchor.documentId)
      if (!document) throw notFound('Document not found')
      if (!Number.isInteger(anchor.page) || anchor.page < 1 || anchor.page > document.page_count) {
        invalid()
      }
    })
  }

  listHighlightsByDocument(input: { documentId: string }): Highlight[] {
    return this.run(() =>
      this.db
        .prepare<unknown[], HighlightRow>(
          'SELECT * FROM highlights WHERE document_id = ? ORDER BY created_at ASC, rowid ASC',
        )
        .all(input.documentId)
        .map((row) => mapHighlight(row)),
    )
  }

  createHighlight(input: {
    anchor: DocumentAnchor
    color: HighlightColor
    note?: string
    linkedCardId?: string
  }): Highlight {
    return this.run(() => {
      const { anchor } = input
      if (!anchor || typeof anchor !== 'object') invalid()
      this.requirePage(anchor)
      if (input.linkedCardId !== undefined) this.requireCardExists(input.linkedCardId)
      const id = insertHighlight(this.db, input)
      return mapHighlight(this.getHighlightRow(id)!)
    })
  }

  updateHighlight(input: {
    highlightId: string
    color?: HighlightColor
    note?: string | null
    linkedCardId?: string | null
  }): Highlight {
    return this.run(() => {
      const row = this.getHighlightRow(input.highlightId)
      if (!row) throw notFound('Highlight not found')
      if (input.color !== undefined && !HIGHLIGHT_COLORS.includes(input.color)) invalid()
      if (input.note !== undefined && input.note !== null && typeof input.note !== 'string') {
        invalid()
      }
      if (input.linkedCardId !== undefined && input.linkedCardId !== null) {
        if (typeof input.linkedCardId !== 'string' || !input.linkedCardId) invalid()
        this.requireCardExists(input.linkedCardId)
      }
      const color = input.color ?? row.color
      const note = input.note === undefined ? row.note : input.note
      const linkedCardId =
        input.linkedCardId === undefined ? row.linked_card_id : input.linkedCardId
      this.db
        .prepare(
          `UPDATE highlights SET color = ?, note = ?, linked_card_id = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(color, note, linkedCardId, new Date().toISOString(), input.highlightId)
      return mapHighlight(this.getHighlightRow(input.highlightId)!)
    })
  }

  deleteHighlight(input: { highlightId: string }) {
    return this.run(() => {
      if (!this.getHighlightRow(input.highlightId)) throw notFound('Highlight not found')
      const remove = this.db.transaction(() => {
        this.db
          .prepare('UPDATE cards SET source_highlight_id = NULL WHERE source_highlight_id = ?')
          .run(input.highlightId)
        this.db.prepare('DELETE FROM highlights WHERE id = ?').run(input.highlightId)
      })
      remove()
      return { deletedId: input.highlightId }
    })
  }

  listCards(input: ListCardsRequest): KnowledgeCard[] {
    return this.run(() => {
      const where: string[] = []
      const params: unknown[] = []
      if (input.documentId !== undefined) {
        if (typeof input.documentId !== 'string' || !input.documentId) invalid()
        where.push('source_document_id = ?')
        params.push(input.documentId)
      }
      if (input.tag !== undefined) {
        if (typeof input.tag !== 'string' || !input.tag) invalid()
        where.push('EXISTS (SELECT 1 FROM card_tags t WHERE t.card_id = cards.id AND t.tag = ?)')
        params.push(input.tag)
      }
      const clause = where.length ? `WHERE ${where.join(' AND ')}` : ''
      return this.db
        .prepare<unknown[], CardRow>(
          `SELECT * FROM cards ${clause} ORDER BY created_at ASC, rowid ASC`,
        )
        .all(...params)
        .map((row) => mapCard(row))
    })
  }

  searchCards(
    input: ListCardsRequest & { query: string; limit?: number },
  ): { card: KnowledgeCard; snippet?: string }[] {
    return this.run(() => searchCardsInDb(this.db, input))
  }

  createCard(input: {
    title: string
    body: string
    tags?: string[]
    source?: CardSourceRef
    relatedCardIds?: string[]
  }): KnowledgeCard {
    return this.run(() => {
      if (typeof input.title !== 'string' || !input.title.trim()) invalid()
      if (typeof input.body !== 'string') invalid()
      if (input.source !== undefined) this.validateSource(input.source)
      const relatedIds = normalizeRelatedIds(input.relatedCardIds)
      this.validateRelatedIds(relatedIds)
      const tags = normalizeTags(input.tags)
      const source = sourceColumns(input.source)
      const id = randomUUID()
      const now = new Date().toISOString()
      const create = this.db.transaction(() => {
        this.db
          .prepare(
            `INSERT INTO cards
              (id, title, body, tags_json, tags_text, source_document_id, source_document_title,
               source_page, source_quote, source_anchor_json, source_highlight_id, related_card_ids_json,
               created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            id,
            input.title.trim(),
            input.body,
            JSON.stringify(tags),
            tags.join(' '),
            source.documentId,
            source.documentTitle,
            source.page,
            source.quote,
            source.anchorJson,
            source.highlightId,
            JSON.stringify(relatedIds),
            now,
            now,
          )
        this.writeCardTags(id, tags)
        this.writeCardRelations(id, relatedIds)
      })
      create()
      return mapCard(this.getCardRow(id)!)
    })
  }

  updateCard(input: {
    cardId: string
    title?: string
    body?: string
    tags?: string[]
    source?: CardSourceRef | null
    relatedCardIds?: string[]
  }): KnowledgeCard {
    return this.run(() => {
      const row = this.getCardRow(input.cardId)
      if (!row) throw notFound('Card not found')
      if (input.title !== undefined && (typeof input.title !== 'string' || !input.title.trim())) {
        invalid()
      }
      if (input.body !== undefined && typeof input.body !== 'string') invalid()
      if (input.source !== undefined && input.source !== null) this.validateSource(input.source)
      let relatedIds = parseStringArray(row.related_card_ids_json)
      if (input.relatedCardIds !== undefined) {
        relatedIds = normalizeRelatedIds(input.relatedCardIds, input.cardId)
        this.validateRelatedIds(relatedIds)
      }
      const tags =
        input.tags === undefined ? parseStringArray(row.tags_json) : normalizeTags(input.tags)
      const source =
        input.source === undefined
          ? {
              documentId: row.source_document_id,
              documentTitle: row.source_document_title,
              page: row.source_page,
              quote: row.source_quote,
              anchorJson: row.source_anchor_json,
              highlightId: row.source_highlight_id,
            }
          : sourceColumns(input.source)
      const title = input.title === undefined ? row.title : input.title.trim()
      const body = input.body === undefined ? row.body : input.body
      const update = this.db.transaction(() => {
        this.db
          .prepare(
            `UPDATE cards
             SET title = ?, body = ?, tags_json = ?, tags_text = ?, source_document_id = ?,
                 source_document_title = ?, source_page = ?, source_quote = ?,
                 source_anchor_json = ?, source_highlight_id = ?, related_card_ids_json = ?, updated_at = ?
             WHERE id = ?`,
          )
          .run(
            title,
            body,
            JSON.stringify(tags),
            tags.join(' '),
            source.documentId,
            source.documentTitle,
            source.page,
            source.quote,
            source.anchorJson,
            source.highlightId,
            JSON.stringify(relatedIds),
            new Date().toISOString(),
            input.cardId,
          )
        if (input.tags !== undefined) this.writeCardTags(input.cardId, tags)
        if (input.relatedCardIds !== undefined) this.writeCardRelations(input.cardId, relatedIds)
      })
      update()
      return mapCard(this.getCardRow(input.cardId)!)
    })
  }

  deleteCard(input: { cardId: string }) {
    return this.run(() => {
      if (!this.getCardRow(input.cardId)) throw notFound('Card not found')
      const remove = this.db.transaction(() => {
        this.db
          .prepare('UPDATE highlights SET linked_card_id = NULL WHERE linked_card_id = ?')
          .run(input.cardId)
        const others = this.db
          .prepare<unknown[], { id: string; related_card_ids_json: string }>(
            'SELECT id, related_card_ids_json FROM cards WHERE id != ?',
          )
          .all(input.cardId)
        for (const other of others) {
          const related = parseStringArray(other.related_card_ids_json)
          if (!related.includes(input.cardId)) continue
          this.db
            .prepare('UPDATE cards SET related_card_ids_json = ? WHERE id = ?')
            .run(JSON.stringify(related.filter((id) => id !== input.cardId)), other.id)
        }
        this.db.prepare('DELETE FROM cards WHERE id = ?').run(input.cardId)
      })
      remove()
      return { deletedId: input.cardId }
    })
  }

  setProviderSecret(providerId: string, encryptedKey: Uint8Array) {
    this.run(() => {
      if (typeof providerId !== 'string' || !providerId) invalid()
      if (!(encryptedKey instanceof Uint8Array) || encryptedKey.length === 0) invalid()
      const now = new Date().toISOString()
      this.db
        .prepare(
          `INSERT INTO provider_secrets (provider_id, encrypted_key, updated_at)
           VALUES (?, ?, ?)
           ON CONFLICT(provider_id) DO UPDATE SET
             encrypted_key = excluded.encrypted_key,
             updated_at = excluded.updated_at`,
        )
        .run(providerId, Buffer.from(encryptedKey), now)
    })
  }

  getProviderSecret(providerId: string): Buffer | undefined {
    return this.run(() => {
      const row = this.db
        .prepare<unknown[], { encrypted_key: Buffer }>(
          'SELECT encrypted_key FROM provider_secrets WHERE provider_id = ?',
        )
        .get(providerId)
      return row ? Buffer.from(row.encrypted_key) : undefined
    })
  }

  hasProviderSecret(providerId: string): boolean {
    return this.run(() => {
      const row = this.db
        .prepare<unknown[], { found: number }>(
          'SELECT 1 AS found FROM provider_secrets WHERE provider_id = ?',
        )
        .get(providerId)
      return row !== undefined
    })
  }

  listProviderSecrets(): string[] {
    return this.run(() =>
      this.db
        .prepare<unknown[], { provider_id: string }>(
          'SELECT provider_id FROM provider_secrets ORDER BY provider_id ASC',
        )
        .all()
        .map((row) => row.provider_id),
    )
  }

  deleteProviderSecret(providerId: string) {
    this.run(() => {
      this.db.prepare('DELETE FROM provider_secrets WHERE provider_id = ?').run(providerId)
    })
  }

  private applyPendingOps(opsJson: string) {
    const parsed: unknown = JSON.parse(opsJson)
    if (!Array.isArray(parsed)) invalid()
    const now = new Date().toISOString()
    for (const op of parsed) {
      if (!op || typeof op !== 'object') invalid()
      const record = op as { providerId?: unknown; encryptedKey?: unknown }
      if (typeof record.providerId !== 'string' || !record.providerId) invalid()
      if (record.encryptedKey === null) {
        this.db.prepare('DELETE FROM provider_secrets WHERE provider_id = ?').run(record.providerId)
        continue
      }
      if (typeof record.encryptedKey !== 'string' || !record.encryptedKey) invalid()
      const encrypted = Buffer.from(record.encryptedKey, 'base64')
      if (encrypted.length === 0) invalid()
      this.db
        .prepare(
          `INSERT INTO provider_secrets (provider_id, encrypted_key, updated_at)
           VALUES (?, ?, ?)
           ON CONFLICT(provider_id) DO UPDATE SET
             encrypted_key = excluded.encrypted_key,
             updated_at = excluded.updated_at`,
        )
        .run(record.providerId, encrypted, now)
    }
  }

  stageSecretCommit(settingsHash: string, commitId: string, ops: SecretCommitOp[]) {
    this.run(() => {
      if (typeof settingsHash !== 'string' || !settingsHash) invalid()
      if (typeof commitId !== 'string' || !commitId) invalid()
      if (!Array.isArray(ops)) invalid()
      const encoded = ops.map((op) => {
        if (!op || typeof op.providerId !== 'string' || !op.providerId) invalid()
        if (op.encryptedKey === null) {
          return { providerId: op.providerId, encryptedKey: null }
        }
        if (!(op.encryptedKey instanceof Uint8Array) || op.encryptedKey.length === 0) invalid()
        return {
          providerId: op.providerId,
          encryptedKey: Buffer.from(op.encryptedKey).toString('base64'),
        }
      })
      this.db
        .prepare(
          `INSERT INTO pending_secret_commits (id, settings_hash, ops_json, commit_id, created_at)
           VALUES (1, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             settings_hash = excluded.settings_hash,
             ops_json = excluded.ops_json,
             commit_id = excluded.commit_id,
             created_at = excluded.created_at`,
        )
        .run(settingsHash, JSON.stringify(encoded), commitId, new Date().toISOString())
    })
  }

  hasPendingSecretCommit(): boolean {
    return this.run(() => {
      const row = this.db
        .prepare<unknown[], { found: number }>(
          'SELECT 1 AS found FROM pending_secret_commits WHERE id = 1',
        )
        .get()
      return row !== undefined
    })
  }

  pendingSecretCommitProviders(): string[] {
    return this.run(() => {
      const row = this.db
        .prepare<unknown[], { ops_json: string }>(
          'SELECT ops_json FROM pending_secret_commits WHERE id = 1',
        )
        .get()
      if (!row) return []
      let parsed: unknown
      try {
        parsed = JSON.parse(row.ops_json)
      } catch {
        return []
      }
      if (!Array.isArray(parsed)) return []
      const providers = new Set<string>()
      for (const op of parsed) {
        if (!op || typeof op !== 'object') continue
        const providerId = (op as { providerId?: unknown }).providerId
        if (typeof providerId === 'string' && providerId) providers.add(providerId)
      }
      return [...providers]
    })
  }

  abortPendingSecretCommit(commitId: string) {
    this.run(() => {
      if (typeof commitId !== 'string' || !commitId) invalid()
      this.db
        .prepare('DELETE FROM pending_secret_commits WHERE id = 1 AND commit_id = ?')
        .run(commitId)
    })
  }

  finalizePendingSecretCommit(settingsHash: string): boolean {
    return this.run(() => {
      if (typeof settingsHash !== 'string' || !settingsHash) invalid()
      const apply = this.db.transaction(() => {
        const row = this.db
          .prepare<unknown[], { settings_hash: string; ops_json: string }>(
            'SELECT settings_hash, ops_json FROM pending_secret_commits WHERE id = 1',
          )
          .get()
        if (!row || row.settings_hash !== settingsHash) return false
        this.applyPendingOps(row.ops_json)
        this.db.prepare('DELETE FROM pending_secret_commits WHERE id = 1').run()
        return true
      })
      return apply()
    })
  }

  reconcilePendingSecrets(settingsHash: string | null): boolean {
    return this.run(() => {
      if (settingsHash !== null && (typeof settingsHash !== 'string' || !settingsHash)) invalid()
      const reconcile = this.db.transaction(() => {
        const row = this.db
          .prepare<unknown[], { settings_hash: string; ops_json: string }>(
            'SELECT settings_hash, ops_json FROM pending_secret_commits WHERE id = 1',
          )
          .get()
        if (!row) return false
        if (settingsHash !== null && row.settings_hash === settingsHash) {
          this.applyPendingOps(row.ops_json)
          this.db.prepare('DELETE FROM pending_secret_commits WHERE id = 1').run()
          return true
        }
        this.db.prepare('DELETE FROM pending_secret_commits WHERE id = 1').run()
        return false
      })
      return reconcile()
    })
  }
}
