import { randomUUID } from 'node:crypto'
import type Database from 'better-sqlite3'
import {
  achievementTypes, evidenceKey, evidenceLimit, portfolioPageSize, publicLink, safeExcerpt,
  type Achievement, type AchievementSummary, type Evidence, type EvidenceRef, type ImpactQuery,
  type Material, type MaterialQuery, type PortfolioItem, type PortfolioPage, type PortfolioQuery,
  type RemoveAchievement, type SaveAchievement,
} from '../../shared/portfolio.ts'
import { validDay } from '../../shared/spaces.ts'
import { invalid, RequestError } from '../ipc/result.ts'
import { SPACE_CATEGORIES } from './repository-helpers.ts'

const summary = `a.id, a.title, a.day, a.type, a.area, a.space_id AS spaceId, a.draft, a.revision,
  (SELECT COUNT(*) FROM achievement_evidence e WHERE e.achievement_id=a.id) AS count`
type Row = Omit<AchievementSummary, 'draft' | 'spaceId' | 'area'> & {
  draft: number; spaceId: string | null; area: Achievement['area'] | null
}
type DetailRow = Row & Pick<Achievement, 'work' | 'contribution' | 'outcome' | 'reflection'> & { originId: string | null }
type Source = { kind: EvidenceRef['kind']; target: string; page: number | null; label: string }

function project(row: Row): AchievementSummary {
  const { id, title, day, type, revision, count, area, spaceId } = row
  return { id, title, day, type, revision, count, draft: !!row.draft,
    ...(area && { area }), ...(spaceId && { spaceId }) }
}

function reference({ kind, target, page }: Source): EvidenceRef {
  if (kind === 'link') return { kind, url: target }
  if (kind === 'pdf' && page) return { kind, id: target, page }
  return { kind, id: target }
}

function conflict(): never {
  throw new RequestError({ code: 'CONFLICT', message: 'Achievement already exists or was changed' })
}

export class Portfolio {
  private readonly db: Database.Database
  private readonly run: <T>(fn: () => T) => T

  constructor(db: Database.Database, run: <T>(fn: () => T) => T) {
    this.db = db
    this.run = run
  }

  listAchievements(query: PortfolioQuery): PortfolioPage {
    return this.run(() => {
      const tests: string[] = []
      const args: string[] = []
      for (const [test, value] of [
        ['area=?', query.area], ['space_id=?', query.spaceId], ['type=?', query.type],
        ['day>=?', query.from], ['day<=?', query.to],
      ] as const) {
        if (value) { tests.push(test); args.push(value) }
      }
      const where = tests.length ? ' WHERE ' + tests.join(' AND ') : ''
      const total = this.db.prepare<string[], { n: number }>('SELECT count(*) n FROM achievements' + where).get(...args)!.n
      const rows = this.db.prepare<unknown[], Row>(`SELECT ${summary} FROM achievements a ${where}
        ORDER BY updated_at DESC, a.id DESC LIMIT ? OFFSET ?`).all(...args, portfolioPageSize, query.offset ?? 0)
      return { total, items: rows.map(project) }
    })
  }

  findMaterials({ kind, query, offset }: MaterialQuery): Material[] {
    return this.run(() => {
      const sql = kind === 'pdf'
        ? "SELECT id, title, page_count AS pages FROM documents WHERE kind='pdf'"
        : `SELECT c.id, c.title, d.day FROM cards c JOIN card_dates d ON c.id=d.card_id
           WHERE d.kind='${kind === 'record' ? 'journal' : 'knowledge'}'`
      return this.db.prepare<[string, number, number], Material>(sql +
        ' AND instr(lower(title),lower(?))>0 ORDER BY updated_at DESC, id DESC LIMIT ? OFFSET ?')
        .all(query.trim(), portfolioPageSize + 1, offset ?? 0)
    })
  }

  evidenceImpact({ kind, id }: ImpactQuery) {
    const where = kind === 'space'
      ? "kind='pdf' AND target IN (SELECT id FROM documents WHERE space_id=?)"
      : kind === 'pdf' ? "kind='pdf' AND target=?" : "kind IN ('card','record') AND target=?"
    return this.run(() => this.db.prepare<[string], { n: number }>(
      'SELECT count(DISTINCT achievement_id) n FROM achievement_evidence WHERE ' + where,
    ).get(id)!.n)
  }

  private resolve(ref: EvidenceRef, label?: string): Evidence {
    if (ref.kind === 'link') {
      if (!publicLink(ref.url) || !URL.canParse(ref.url)) invalid()
      return { ref, title: ref.url, missing: false }
    }
    const item = ref.kind === 'pdf'
      ? this.db.prepare<[string], Material>("SELECT title, page_count AS pages FROM documents WHERE id=? AND kind='pdf'").get(ref.id)
      : this.db.prepare<[string, string], Material>(
        'SELECT c.title FROM cards c JOIN card_dates d ON c.id=d.card_id WHERE c.id=? AND d.kind=?',
      ).get(ref.id, ref.kind === 'record' ? 'journal' : 'knowledge')
    const missing = !item || (ref.kind === 'pdf' && ref.page !== undefined &&
      (!Number.isSafeInteger(ref.page) || ref.page < 1 || ref.page > item.pages!))
    // A pre-existing broken reference may stay, but cannot be forged on input.
    if (missing && label === undefined) invalid()
    return { ref, missing, title: (item && safeExcerpt(item.title)) || label || '未命名材料' }
  }

  getAchievement(query: PortfolioItem): Achievement | null {
    return this.run(() => {
      const byId = 'id' in query
      const row = this.db.prepare<[string], DetailRow>(
        `SELECT ${summary}, a.work, a.contribution, a.outcome, a.reflection, a.origin_id AS originId
         FROM achievements a WHERE ${byId ? 'a.id' : 'a.origin_id'}=?`,
      ).get(byId ? query.id : query.recordId)
      if (!row) return null
      const evidence = this.db.prepare<[string], Source>(
        'SELECT kind,target,page,label FROM achievement_evidence WHERE achievement_id=? ORDER BY position',
      ).all(row.id).map((source) => this.resolve(reference(source), source.label))
      const { work, contribution, outcome, reflection, originId } = row
      return { ...project(row), work, contribution, outcome, reflection, evidence, ...(originId && { originId }) }
    })
  }

  saveAchievement(input: SaveAchievement): Achievement {
    return this.run(() => this.db.transaction(() => {
      const { title, day, type, area, spaceId, originId, draft, work, contribution, outcome, reflection, evidence } = input
      if (!title.trim() || title.length > 160 || !validDay(day) || !achievementTypes.includes(type) ||
        (area && !SPACE_CATEGORIES.includes(area)) || evidence.length > evidenceLimit ||
        [work, contribution, outcome, reflection].some((text) => text.length > 16000) ||
        new Set(evidence.map(evidenceKey)).size !== evidence.length) invalid()
      if (spaceId && !this.db.prepare('SELECT 1 FROM spaces WHERE id=?').get(spaceId)) invalid()
      if (originId && !evidence.some((ref) => ref.kind === 'record' && ref.id === originId)) invalid()
      const old = input.id ? this.getAchievement({ id: input.id }) : null
      if (input.id ? !old || old.revision !== input.revision : input.revision !== undefined) conflict()
      if (originId && this.db.prepare('SELECT 1 FROM achievements WHERE origin_id=? AND id!=?')
        .get(originId, input.id ?? '')) conflict()
      const prior = new Map(old?.evidence.map((e) => [evidenceKey(e.ref), e.title]))
      const id = input.id ?? randomUUID()
      this.db.prepare(`
        INSERT INTO achievements (id,title,day,type,area,space_id,origin_id,work,contribution,outcome,reflection,draft,updated_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(id) DO UPDATE SET title=excluded.title, day=excluded.day, type=excluded.type, area=excluded.area,
          space_id=excluded.space_id, origin_id=excluded.origin_id, work=excluded.work, contribution=excluded.contribution,
          outcome=excluded.outcome, reflection=excluded.reflection, draft=excluded.draft,
          updated_at=excluded.updated_at, revision=revision+1
      `).run(id, title.trim(), day, type, area ?? null, spaceId ?? null, originId ?? null,
        work, contribution, outcome, reflection, draft ? 1 : 0, new Date().toISOString())
      this.db.prepare('DELETE FROM achievement_evidence WHERE achievement_id=?').run(id)
      const attach = this.db.prepare(`INSERT INTO achievement_evidence
        (achievement_id,position,kind,target,page,label) VALUES (?,?,?,?,?,?)`)
      evidence.forEach((ref, position) => {
        const { title: label } = this.resolve(ref, prior.get(evidenceKey(ref)))
        attach.run(id, position, ref.kind, ref.kind === 'link' ? ref.url : ref.id,
          ref.kind === 'pdf' ? ref.page ?? null : null, ref.kind === 'link' ? '' : label)
      })
      return this.getAchievement({ id })!
    })())
  }

  deleteAchievement({ id, revision }: RemoveAchievement) {
    return this.run(() => {
      if (!this.db.prepare('DELETE FROM achievements WHERE id=? AND revision=?').run(id, revision).changes) conflict()
      return { deletedId: id }
    })
  }
}
