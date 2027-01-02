import { evidenceKey, safeExcerpt, type Achievement, type AchievementText, type AchievementType,
  type Evidence, type MaterialKind, type PortfolioQuery, type SaveAchievement } from '../../../../shared/portfolio.ts'
import type { Semester } from '../../../../shared/spaces.ts'
import { localDay, type Entry } from '../workspace/entries.ts'

export type PortfolioFilter = Pick<PortfolioQuery, 'type' | 'spaceId' | 'area'> & { semesterId?: string }
export type PortfolioDialog =
  | { mode: 'new'; recordId?: string }
  | { mode: 'edit'; item: Achievement }
  | { mode: 'copy'; item: Achievement; only?: string }

export const types: Record<AchievementType, string> = {
  project: '项目作品', competition: '竞赛', paper: '论文', practice: '实践', award: '证书与奖项', other: '其他',
}
export const sources: Record<MaterialKind | 'link', string> = {
  pdf: 'PDF', record: '成长记录', card: '知识卡片', link: '作品链接',
}
export const fields: [keyof AchievementText, string, string][] = [
  ['work', '做了什么', '项目目标或团队完成的工作'],
  ['contribution', '我负责什么', '我具体做了哪些事'],
  ['outcome', '结果如何', '完成的作品、反馈或收获'],
  ['reflection', '下次改进什么', '留给自己的复盘'],
]

export type Form = Omit<SaveAchievement, 'evidence'> & { evidence: Evidence[] }

export function newForm(entry?: Entry): Form {
  return {
    type: 'project', title: entry?.card.title.slice(0, 160) ?? '', day: entry?.day || localDay(new Date()),
    draft: true, work: '', contribution: '', outcome: '', reflection: '',
    area: entry?.area, spaceId: entry?.projectId, originId: entry?.card.id,
    evidence: entry ? [{ ref: { kind: 'record', id: entry.card.id }, title: entry.card.title, missing: false }] : [],
  }
}

export function saveRequest(form: Form, draft: boolean): SaveAchievement {
  const { id, revision, type, day, originId, spaceId, area, work, contribution, outcome, reflection } = form
  const evidence = form.evidence.map((e) => e.ref)
  return { id, revision, title: form.title.trim(), day, type, draft, spaceId, area,
    originId: evidence.some((ref) => ref.kind === 'record' && ref.id === originId) ? originId : undefined,
    work, contribution, outcome, reflection, evidence }
}

export function filterQuery({ semesterId, ...filter }: PortfolioFilter, semesters: Semester[]) {
  const term = semesters.find((s) => s.id === semesterId)
  return { ...filter, ...(term && { from: term.startsOn, to: term.endsOn }) }
}

export function citation({ title, ref }: Evidence) {
  if (ref.kind === 'link') return ref.url
  return title + (ref.kind === 'pdf' && ref.page ? ' · 第 ' + ref.page + ' 页' : '')
}

export function copyOptions(item: Achievement) {
  const rows = [
    { key: 'title', label: '标题', text: item.title },
    ...fields.map(([key, label]) => ({ key, label, text: item[key] })),
    ...item.evidence.filter((e) => !e.missing).map((e) => ({
      key: evidenceKey(e.ref), label: sources[e.ref.kind], text: citation(e),
    })),
  ]
  return rows.filter((r) => r.text.trim()).map((r) => {
    const text = safeExcerpt(r.text)
    return { ...r, text, filtered: text !== r.text.trim() }
  })
}

export function preview(rows: ReturnType<typeof copyOptions>, selected: Set<string>) {
  return rows.filter((r) => selected.has(r.key) && r.text).map((r) =>
    r.key === 'title' ? r.text : r.label + '｜' + r.text,
  ).join('\n\n')
}
