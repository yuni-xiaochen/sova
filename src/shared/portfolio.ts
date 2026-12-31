import type { CourseSpace } from './document.ts'

export const achievementTypes = ['project', 'competition', 'paper', 'practice', 'award', 'other'] as const
export type AchievementType = typeof achievementTypes[number]
export type MaterialKind = 'pdf' | 'card' | 'record'
export type EvidenceRef =
  | { kind: 'pdf'; id: string; page?: number }
  | { kind: 'card' | 'record'; id: string }
  | { kind: 'link'; url: string }

export interface Material {
  id: string
  title: string
  pages?: number
  day?: string
}

export interface Evidence {
  ref: EvidenceRef
  title: string
  missing: boolean
}

export interface PortfolioQuery {
  area?: CourseSpace['category']
  spaceId?: string
  type?: AchievementType
  from?: string
  to?: string
  offset?: number
}

export interface AchievementSummary {
  id: string
  title: string
  day: string
  type: AchievementType
  area?: CourseSpace['category']
  spaceId?: string
  draft: boolean
  count: number
  revision: number
}

export interface AchievementText {
  work: string
  contribution: string
  outcome: string
  reflection: string
}

export interface Achievement extends AchievementSummary, AchievementText {
  originId?: string
  evidence: Evidence[]
}

export interface SaveAchievement extends Omit<Achievement, 'id' | 'count' | 'revision' | 'evidence'> {
  id?: string
  revision?: number
  evidence: EvidenceRef[]
}

export type PortfolioItem = { id: string } | { recordId: string }
export type PortfolioPage = { items: AchievementSummary[]; total: number }
export type MaterialQuery = { kind: MaterialKind; query: string; offset?: number }
export type ImpactQuery = { kind: 'card' | 'pdf' | 'space'; id: string }
export type RemoveAchievement = { id: string; revision: number }

export const portfolioPageSize = 16
export const evidenceLimit = 40
export function evidenceKey(ref: EvidenceRef) {
  if (ref.kind === 'link') return 'link:' + ref.url
  return [ref.kind, ref.id, ref.kind === 'pdf' ? ref.page : ''].join(':')
}

// Keep private lines out of both the preview and the clipboard.
const secret = /(?:\b(?:api[-_ ]?key|access[-_ ]?token|token|authorization|secret|password|passwd|bearer|private[-_ ]?key)\b|密码|密钥|令牌)\s*(?:["']?\s*[:=：]|\s+)|\b(?:sk-|gh[pousr]_|github_pat_|AKIA|xox[baprs]-|eyJ)[\w.-]{6,}|-----BEGIN .*PRIVATE KEY-----|[a-z\d_-]{40,}/i
const path = /(?:file:|[a-z]:[\\/]|\\\\|~\/|(?:^|[\s("'=:：])\/(?!\/)|\/(?:users|home|var|tmp|private|mnt|volumes|etc|opt|root|storage)\/)/i
export function safeExcerpt(input: string) {
  if (/-----BEGIN .*PRIVATE KEY-----/i.test(input)) return ''
  return input.split(/\r\n?|\n/).filter((line) => !secret.test(line) && !path.test(line.replace(/https?:\/\//gi, ''))).join('\n').trim()
}

export function publicLink(value: string) {
  return value.length <= 2048 && /^https?:\/\/[^/@\s?#\\]+(?:[/?#][^\s\\]*)?$/i.test(value)
    && safeExcerpt(value) === value && !/[?&#](?:key|sig|signature|auth|code|credential|x-amz-\w+)=/i.test(value)
}
