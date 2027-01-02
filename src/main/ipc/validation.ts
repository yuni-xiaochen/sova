import { achievementTypes, evidenceLimit, publicLink } from '../../shared/portfolio.ts'
import { validDay } from '../../shared/spaces.ts'
import type { NormalizedRect } from '../../shared/document.ts'
import type { IpcInvokeChannel, IpcInvokeRequest } from '../../shared/ipc.ts'
import { invalid } from './result.ts'

type Check = (value: unknown) => boolean
const text = (value: unknown) => typeof value === 'string'
const nonempty: Check = (value) => text(value) && value.trim().length > 0
const natural = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
const positive: Check = (value) => natural(value) && value !== 0
const optional =
  (check: Check): Check =>
  (value) =>
    value === undefined || check(value)
const nullable =
  (check: Check): Check =>
  (value) =>
    value === null || check(value)
const oneOf =
  (...values: string[]): Check =>
  (value) =>
    text(value) && values.includes(value)
const strings: Check = (value) => {
  if (!Array.isArray(value) || Object.keys(value).length !== value.length) return false
  for (const item of value) if (!nonempty(item)) return false
  return true
}

function plain(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object') return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function shape(fields: Record<string, Check>): Check {
  return (value) =>
    plain(value) &&
    Object.keys(value).every((key) => Object.hasOwn(fields, key)) &&
    Object.entries(fields).every(([key, check]) =>
      check(Object.hasOwn(value, key) ? value[key] : undefined),
    )
}

export function validPageCount(value: unknown): value is number {
  return natural(value) && value > 0 && value <= 2_147_483_647
}

const unit = (v: unknown): v is number =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1
const size: Check = (v) => typeof v === 'number' && Number.isFinite(v) && v > 0
const rect = shape({ x: unit, y: unit, width: size, height: size })

export function validRects(value: unknown): value is NormalizedRect[] {
  if (!Array.isArray(value) || value.length > 200 || Object.keys(value).length !== value.length)
    return false
  for (const r of value) {
    if (!rect(r) || r.x >= 1 || r.y >= 1 || r.x + r.width > 1.001 || r.y + r.height > 1.001)
      return false
    const width = Math.min(r.width, 1 - r.x)
    const height = Math.min(r.height, 1 - r.y)
    if (!(width * height > 0) || r.x + width <= r.x || r.y + height <= r.y) return false
    // IPC payloads and decoded storage JSON are owned by this boundary.
    if (width !== r.width) r.width = width
    if (height !== r.height) r.height = height
  }
  return true
}

const details = {
  prefix: optional(text),
  suffix: optional(text),
  startOffset: optional(natural),
  endOffset: optional(natural),
  rects: optional(validRects),
}
function withDetails(fields: Record<string, Check>): Check {
  const check = shape({ ...fields, ...details })
  return (value) => {
    if (!plain(value) || !check(value)) return false
    const { startOffset, endOffset } = value
    return (
      typeof startOffset !== 'number' || typeof endOffset !== 'number' || startOffset <= endOffset
    )
  }
}
export const validAnchorDetails = withDetails({})
const anchor = withDetails({ documentId: nonempty, page: positive, exactQuote: nonempty })
const color = oneOf('yellow', 'indigo', 'green', 'rose')
const source = withDetails({
  exactQuote: optional(text),
  documentId: nonempty,
  documentTitle: nonempty,
  page: positive,
  quote: optional(text),
  highlightId: optional(nonempty),
})
const filters = { documentId: optional(nonempty), tag: optional(nonempty) }
const links = { tags: optional(strings), relatedCardIds: optional(strings) }
const turn = { sessionId: nonempty, turnId: nonempty }

const theme = oneOf('system', 'light', 'dark')
export const providerIds = ['openai-compatible', 'deepseek', 'fake-agent'] as const
const provider = oneOf(...providerIds)
const labels = { label: text, baseUrl: text, model: text }
const patch = optional(
  shape({
    label: optional(text),
    baseUrl: optional(text),
    model: optional(text),
    apiKey: optional(nullable(text)),
  }),
)
export const validSettings = shape({
  theme,
  activeProvider: provider,
  providers: shape(
    Object.fromEntries(
      providerIds.map((id) => [
        id,
        shape({ id: oneOf(id), ...labels, hasApiKey: (value) => typeof value === 'boolean' }),
      ]),
    ),
  ),
  updatedAt: (value) => text(value) && Number.isFinite(Date.parse(value)),
})

const noRequest: Check = (value) => value === undefined
const agentTurn = shape({
  ...turn,
  role: oneOf('tutor', 'researcher', 'curator'),
  prompt: nonempty,
  action: optional(oneOf('explain', 'derive-formula', 'example', 'save-card', 'add-vocab')),
  selection: optional(anchor),
  surroundingContext: optional(text),
  documentId: optional(nonempty),
  currentPage: optional(positive),
})
const day: Check = (value) => text(value) && validDay(value)
const flag: Check = (value) => typeof value === 'boolean'
const event = optional(shape({ day: optional(day), milestone: optional(flag) }))
const calendarFilters = {
  area: optional(oneOf('course', 'research', 'career', 'exam', 'interest')),
  spaceId: optional(nonempty), milestonesOnly: optional(flag),
}
const bounded = (limit: number): Check => (v) => text(v) && v.length <= limit
const materialKind = oneOf('pdf', 'card', 'record')
const evidence = [
  shape({ kind: oneOf('pdf'), id: nonempty, page: optional(validPageCount) }),
  shape({ kind: oneOf('card', 'record'), id: nonempty }),
  shape({ kind: oneOf('link'), url: (v) => text(v) && publicLink(v) }),
]
const portfolioFilters = { area: calendarFilters.area, spaceId: optional(nonempty) }
const changes = [
  shape({ action: oneOf('saveSemester'), id: optional(nonempty), name: nonempty, startsOn: day, endsOn: day }),
  shape({ action: oneOf('deleteSemester'), semesterId: nonempty }),
  shape({ action: oneOf('select'), selection: (v) =>
    oneOf('all', 'auto', 'unassigned')(v) || shape({ semesterId: nonempty })(v) }),
  shape({ action: oneOf('assign'), spaceId: nonempty, semesterIds: strings }),
  shape({ action: oneOf('favorite'), spaceId: nonempty, value: (v) => typeof v === 'boolean' }),
  shape({ action: oneOf('visit'), spaceId: nonempty, documentId: optional(nonempty) }),
  shape({ action: oneOf('clearRecent') }),
]
const checks = {
  'spaces.list': noRequest,
  'spaces.organizer': noRequest,
  'spaces.organize': (value) => changes.some((check) => check(value)),
  'spaces.create': shape({
    name: nonempty,
    category: oneOf('course', 'research', 'exam', 'interest', 'career'),
    semester: optional(text),
    semesterId: optional(nonempty),
  }),
  'spaces.delete': shape({
    spaceId: nonempty,
    cascadeDocuments: optional((v) => typeof v === 'boolean'),
  }),
  'documents.list': shape({ spaceId: optional(nonempty) }),
  'documents.importPdf': shape({
    spaceId: nonempty,
    filePath: optional(nonempty),
    title: optional(nonempty),
    tags: optional(strings),
  }),
  'documents.updateProgress': shape({
    documentId: nonempty,
    lastReadPage: positive,
    pageCount: optional(validPageCount),
  }),
  'documents.delete': shape({ documentId: nonempty }),
  'highlights.listByDocument': shape({ documentId: nonempty }),
  'highlights.create': shape({
    anchor,
    color,
    note: optional(text),
    linkedCardId: optional(nonempty),
  }),
  'highlights.update': shape({
    highlightId: nonempty,
    color: optional(color),
    note: optional(nullable(text)),
    linkedCardId: optional(nullable(nonempty)),
  }),
  'highlights.delete': shape({ highlightId: nonempty }),
  'portfolio.list': shape({ ...portfolioFilters, type: optional(oneOf(...achievementTypes)),
    from: optional(day), to: optional(day), offset: optional(natural) }),
  'portfolio.get': (v) => shape({ id: nonempty })(v) || shape({ recordId: nonempty })(v),
  'portfolio.save': shape({
    ...portfolioFilters, id: optional(nonempty), revision: optional(positive), originId: optional(nonempty),
    title: (v) => nonempty(v) && bounded(160)(v), day, type: oneOf(...achievementTypes), draft: flag,
    work: bounded(16000), contribution: bounded(16000), outcome: bounded(16000), reflection: bounded(16000),
    evidence: (v) => Array.isArray(v) && v.length <= evidenceLimit &&
      Object.keys(v).length === v.length && v.every((item) => evidence.some((check) => check(item))),
  }),
  'portfolio.delete': shape({ id: nonempty, revision: positive }),
  'portfolio.materials': shape({ kind: materialKind, query: bounded(200), offset: optional(natural) }),
  'portfolio.impact': shape({ kind: oneOf('pdf', 'card', 'space'), id: nonempty }),
  'cards.list': shape({ ...filters, day: optional(day) }),
  'cards.get': shape({ cardId: nonempty }),
  'cards.home': shape({ day }),
  'cards.calendar': shape({ from: day, to: day, ...calendarFilters, personalOnly: optional(flag) }),
  'cards.timeline': shape({
    ...calendarFilters, from: optional(day), to: optional(day),
    limit: optional((v) => natural(v) && v > 0 && v <= 100),
    cursor: optional(shape({ day, id: nonempty })),
  }),
  'cards.search': shape({ ...filters, query: text, limit: optional(positive) }),
  'cards.create': shape({ title: nonempty, body: text, ...links, source: optional(source), event }),
  'cards.update': shape({
    event,
    cardId: nonempty,
    title: optional(nonempty),
    body: optional(text),
    ...links,
    source: optional(nullable(source)),
  }),
  'cards.delete': shape({ cardId: nonempty }),
  'agent.startTurn': (value) => {
    if (!agentTurn(value)) return false
    const request = value as {
      documentId?: string
      selection?: { documentId?: string }
    }
    if (request.documentId && request.selection?.documentId) {
      return request.documentId.trim() === request.selection.documentId.trim()
    }
    return true
  },
  'agent.cancelTurn': shape({
    ...turn,
    clearSession: optional((value) => typeof value === 'boolean'),
  }),
  'settings.get': noRequest,
  'settings.update': shape({
    theme: optional(theme),
    activeProvider: optional(provider),
    providers: optional(shape(Object.fromEntries(providerIds.map((id) => [id, patch])))),
  }),
} satisfies Record<IpcInvokeChannel, Check>

export function parseRequest<C extends IpcInvokeChannel>(
  channel: C,
  args: unknown[],
): IpcInvokeRequest<C> {
  if (args.length > 1 || !checks[channel](args[0])) invalid()
  return args[0] as IpcInvokeRequest<C>
}
