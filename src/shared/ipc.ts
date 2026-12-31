import type {
  Achievement, PortfolioItem, PortfolioPage, PortfolioQuery, SaveAchievement, RemoveAchievement,
  Material, MaterialQuery, ImpactQuery,
} from './portfolio.ts'
import type { AgentStreamEvent, AgentTurnRequest } from './agent.ts'
import type { Highlight, HighlightColor } from './annotation.ts'
import type { SpaceChange, SpaceOrganizer } from './spaces.ts'
import type { CourseSpace, DocumentAnchor, StudyDocument } from './document.ts'
import type { CardSourceRef, KnowledgeCard } from './knowledge.ts'
import type { EventChange, TimelineQuery, TimelinePage, CalendarQuery, HomeSnapshot } from './timeline.ts'

export type IpcErrorCode =
  | 'INVALID_INPUT'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'PERMISSION_DENIED'
  | 'CANCELLED'
  | 'STORAGE_ERROR'
  | 'PROVIDER_ERROR'
  | 'INTERNAL_ERROR'

export type IpcSerializablePrimitive = string | number | boolean | null
export type IpcSerializableValue =
  | IpcSerializablePrimitive
  | IpcSerializableValue[]
  | { [key: string]: IpcSerializableValue }

export interface IpcError {
  code: IpcErrorCode
  message: string
  details?: Record<string, IpcSerializableValue>
}

export type IpcResult<T> = { ok: true; data: T } | { ok: false; error: IpcError }

export interface DeleteEntityResponse {
  deletedId: string
}

export interface CreateSpaceRequest {
  name: string
  category: CourseSpace['category']
  semester?: string
  semesterId?: string
}

export interface DeleteSpaceRequest {
  spaceId: string
  cascadeDocuments?: boolean
}

export interface ListDocumentsRequest {
  spaceId?: string
}

export interface ImportPdfRequest {
  spaceId: string
  /** 省略时由主进程打开文件选择器，用户取消选择时返回 null。 */
  filePath?: string
  title?: string
  tags?: string[]
}

export interface ImportPdfResponse {
  document: StudyDocument
  duplicated: boolean
}

export interface UpdateDocumentProgressRequest {
  documentId: string
  lastReadPage: number
  pageCount?: number
}

export interface DeleteDocumentRequest {
  documentId: string
}

export interface ListHighlightsByDocumentRequest {
  documentId: string
}

export interface CreateHighlightRequest {
  anchor: DocumentAnchor
  color: HighlightColor
  note?: string
  linkedCardId?: string
}

export interface UpdateHighlightRequest {
  highlightId: string
  color?: HighlightColor
  note?: string | null
  linkedCardId?: string | null
}

export interface DeleteHighlightRequest {
  highlightId: string
}

export interface ListCardsRequest {
  documentId?: string
  tag?: string
}

export interface SearchCardsRequest extends ListCardsRequest {
  query: string
  limit?: number
}

export interface CardSearchResult {
  card: KnowledgeCard
  snippet?: string
}

export interface CreateCardRequest {
  event?: EventChange
  title: string
  body: string
  tags?: string[]
  source?: CardSourceRef
  relatedCardIds?: string[]
}

export interface UpdateCardRequest {
  event?: EventChange
  cardId: string
  title?: string
  body?: string
  tags?: string[]
  source?: CardSourceRef | null
  relatedCardIds?: string[]
}

export interface DeleteCardRequest {
  cardId: string
}

export interface StartAgentTurnResponse {
  sessionId: string
  turnId: string
}

export interface CancelAgentTurnRequest {
  sessionId: string
  turnId: string
  /** 取消当前 turn 并释放该 sessionId 的运行期对话历史（用于清空会话）。 */
  clearSession?: boolean
}

export interface CancelAgentTurnResponse {
  turnId: string
  cancelled: boolean
}

export interface AgentStreamPushEvent {
  sessionId: string
  /** 取消流时由宿主发出 turn.error，且 code 为 'CANCELLED'。 */
  event: AgentStreamEvent
}

export type ThemeMode = 'system' | 'light' | 'dark'
export type ModelProviderPresetId = 'openai-compatible' | 'deepseek' | 'fake-agent'

export interface ModelProviderConfig {
  id: ModelProviderPresetId
  label: string
  baseUrl: string
  model: string
  hasApiKey: boolean
  /** 禁止通过对象展开将明文密钥带入响应。 */
  apiKey?: never
}

export interface AppSettings {
  theme: ThemeMode
  activeProvider: ModelProviderPresetId
  providers: Record<ModelProviderPresetId, ModelProviderConfig>
  /** ISO-8601 */
  updatedAt: string
}

export interface ModelProviderConfigPatch {
  label?: string
  baseUrl?: string
  model?: string
  /** 仅单向写入主进程安全存储，传 null 清除。settings.get 和 settings.update 均不回传密钥。 */
  apiKey?: string | null
}

export interface UpdateSettingsRequest {
  theme?: ThemeMode
  activeProvider?: ModelProviderPresetId
  providers?: Partial<Record<ModelProviderPresetId, ModelProviderConfigPatch>>
}

export const IPC_INVOKE_CHANNELS = {
  spacesList: 'spaces.list',
  spacesOrganizer: 'spaces.organizer',
  spacesOrganize: 'spaces.organize',
  spacesCreate: 'spaces.create',
  spacesDelete: 'spaces.delete',
  documentsList: 'documents.list',
  documentsImportPdf: 'documents.importPdf',
  documentsUpdateProgress: 'documents.updateProgress',
  documentsDelete: 'documents.delete',
  highlightsListByDocument: 'highlights.listByDocument',
  highlightsCreate: 'highlights.create',
  highlightsUpdate: 'highlights.update',
  highlightsDelete: 'highlights.delete',
  portfolioList: 'portfolio.list',
  portfolioGet: 'portfolio.get',
  portfolioSave: 'portfolio.save',
  portfolioDelete: 'portfolio.delete',
  portfolioMaterials: 'portfolio.materials',
  portfolioImpact: 'portfolio.impact',
  cardsList: 'cards.list',
  cardsGet: 'cards.get',
  cardsTimeline: 'cards.timeline',
  cardsHome: 'cards.home',
  cardsCalendar: 'cards.calendar',
  cardsSearch: 'cards.search',
  cardsCreate: 'cards.create',
  cardsUpdate: 'cards.update',
  cardsDelete: 'cards.delete',
  agentStartTurn: 'agent.startTurn',
  agentCancelTurn: 'agent.cancelTurn',
  settingsGet: 'settings.get',
  settingsUpdate: 'settings.update',
} as const satisfies Record<string, IpcInvokeChannel>

export const IPC_EVENT_CHANNELS = {
  agentStreamEvent: 'agent.streamEvent',
} as const satisfies Record<string, IpcEventChannel>

interface InvokeSpec<Request, Response> {
  request: Request
  response: Response
}

export interface IpcInvokeContract {
  'spaces.list': InvokeSpec<void, CourseSpace[]>
  'spaces.organizer': InvokeSpec<void, SpaceOrganizer>
  'spaces.organize': InvokeSpec<SpaceChange, SpaceOrganizer>
  'spaces.create': InvokeSpec<CreateSpaceRequest, CourseSpace>
  'spaces.delete': InvokeSpec<DeleteSpaceRequest, DeleteEntityResponse>
  'documents.list': InvokeSpec<ListDocumentsRequest, StudyDocument[]>
  'documents.importPdf': InvokeSpec<ImportPdfRequest, ImportPdfResponse | null>
  'documents.updateProgress': InvokeSpec<UpdateDocumentProgressRequest, StudyDocument>
  'documents.delete': InvokeSpec<DeleteDocumentRequest, DeleteEntityResponse>
  'highlights.listByDocument': InvokeSpec<ListHighlightsByDocumentRequest, Highlight[]>
  'highlights.create': InvokeSpec<CreateHighlightRequest, Highlight>
  'highlights.update': InvokeSpec<UpdateHighlightRequest, Highlight>
  'highlights.delete': InvokeSpec<DeleteHighlightRequest, DeleteEntityResponse>
  'portfolio.list': InvokeSpec<PortfolioQuery, PortfolioPage>
  'portfolio.get': InvokeSpec<PortfolioItem, Achievement | null>
  'portfolio.save': InvokeSpec<SaveAchievement, Achievement>
  'portfolio.delete': InvokeSpec<RemoveAchievement, DeleteEntityResponse>
  'portfolio.materials': InvokeSpec<MaterialQuery, Material[]>
  'portfolio.impact': InvokeSpec<ImpactQuery, number>
  'cards.list': InvokeSpec<ListCardsRequest & { day?: string }, KnowledgeCard[]>
  'cards.get': InvokeSpec<{ cardId: string }, KnowledgeCard>
  'cards.timeline': InvokeSpec<TimelineQuery, TimelinePage>
  'cards.home': InvokeSpec<{ day: string }, HomeSnapshot>
  'cards.calendar': InvokeSpec<CalendarQuery, string[]>
  'cards.search': InvokeSpec<SearchCardsRequest, CardSearchResult[]>
  'cards.create': InvokeSpec<CreateCardRequest, KnowledgeCard>
  'cards.update': InvokeSpec<UpdateCardRequest, KnowledgeCard>
  'cards.delete': InvokeSpec<DeleteCardRequest, DeleteEntityResponse>
  'agent.startTurn': InvokeSpec<AgentTurnRequest, StartAgentTurnResponse>
  'agent.cancelTurn': InvokeSpec<CancelAgentTurnRequest, CancelAgentTurnResponse>
  'settings.get': InvokeSpec<void, AppSettings>
  'settings.update': InvokeSpec<UpdateSettingsRequest, AppSettings>
}

export type IpcInvokeChannel = keyof IpcInvokeContract
export type IpcInvokeRequest<C extends IpcInvokeChannel> = IpcInvokeContract[C]['request']
export type IpcInvokeResponse<C extends IpcInvokeChannel> = IpcInvokeContract[C]['response']

export interface IpcEventContract {
  'agent.streamEvent': AgentStreamPushEvent
}

export type IpcEventChannel = keyof IpcEventContract
export type IpcUnsubscribe = () => void

// satisfies 校验常量值合法，反向检查契约中的每个频道都有对应常量。
type Values<T> = T[keyof T]
type AssertNever<T extends never> = T
export type IpcMissingChannels = AssertNever<
  | Exclude<IpcInvokeChannel, Values<typeof IPC_INVOKE_CHANNELS>>
  | Exclude<IpcEventChannel, Values<typeof IPC_EVENT_CHANNELS>>
>

export type IpcInvokeArgs = {
  [C in IpcInvokeChannel]: IpcInvokeRequest<C> extends void
    ? [channel: C]
    : [channel: C, request: IpcInvokeRequest<C>]
}[IpcInvokeChannel]

export type IpcEventArgs = {
  [C in IpcEventChannel]: [channel: C, listener: (payload: IpcEventContract[C]) => void]
}[IpcEventChannel]

export interface SovaIpcApi {
  invoke<A extends IpcInvokeArgs>(...args: A): Promise<IpcResult<IpcInvokeResponse<A[0]>>>
  on(...args: IpcEventArgs): IpcUnsubscribe
}
