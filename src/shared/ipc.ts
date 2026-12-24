import type { AgentStreamEvent, AgentTurnRequest } from './agent.ts'
import type { Highlight, HighlightColor } from './annotation.ts'
import type { CourseSpace, DocumentAnchor, StudyDocument } from './document.ts'
import type { CardSourceRef, KnowledgeCard } from './knowledge.ts'

export type IpcErrorCode =
  | 'INVALID_INPUT'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'PERMISSION_DENIED'
  | 'CANCELLED'
  | 'STORAGE_ERROR'
  | 'PROVIDER_ERROR'
  | 'INTERNAL_ERROR'

export interface IpcError {
  code: IpcErrorCode
  message: string
  details?: Record<string, unknown>
}

export type IpcResult<T> = { ok: true; data: T } | { ok: false; error: IpcError }

export interface DeleteEntityResponse {
  deletedId: string
}

export interface CreateSpaceRequest {
  name: string
  category: CourseSpace['category']
  semester?: string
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
  title: string
  body: string
  tags?: string[]
  source?: CardSourceRef
  relatedCardIds?: string[]
}

export interface UpdateCardRequest {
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
  cardsList: 'cards.list',
  cardsSearch: 'cards.search',
  cardsCreate: 'cards.create',
  cardsUpdate: 'cards.update',
  cardsDelete: 'cards.delete',
  agentStartTurn: 'agent.startTurn',
  agentCancelTurn: 'agent.cancelTurn',
  settingsGet: 'settings.get',
  settingsUpdate: 'settings.update',
} as const

export const IPC_EVENT_CHANNELS = {
  agentStreamEvent: 'agent.streamEvent',
} as const

interface InvokeSpec<Request, Response> {
  request: Request
  response: Response
}

export interface IpcInvokeContract {
  [IPC_INVOKE_CHANNELS.spacesList]: InvokeSpec<void, CourseSpace[]>
  [IPC_INVOKE_CHANNELS.spacesCreate]: InvokeSpec<CreateSpaceRequest, CourseSpace>
  [IPC_INVOKE_CHANNELS.spacesDelete]: InvokeSpec<DeleteSpaceRequest, DeleteEntityResponse>
  [IPC_INVOKE_CHANNELS.documentsList]: InvokeSpec<ListDocumentsRequest, StudyDocument[]>
  [IPC_INVOKE_CHANNELS.documentsImportPdf]: InvokeSpec<ImportPdfRequest, ImportPdfResponse | null>
  [IPC_INVOKE_CHANNELS.documentsUpdateProgress]: InvokeSpec<
    UpdateDocumentProgressRequest,
    StudyDocument
  >
  [IPC_INVOKE_CHANNELS.documentsDelete]: InvokeSpec<DeleteDocumentRequest, DeleteEntityResponse>
  [IPC_INVOKE_CHANNELS.highlightsListByDocument]: InvokeSpec<
    ListHighlightsByDocumentRequest,
    Highlight[]
  >
  [IPC_INVOKE_CHANNELS.highlightsCreate]: InvokeSpec<CreateHighlightRequest, Highlight>
  [IPC_INVOKE_CHANNELS.highlightsUpdate]: InvokeSpec<UpdateHighlightRequest, Highlight>
  [IPC_INVOKE_CHANNELS.highlightsDelete]: InvokeSpec<DeleteHighlightRequest, DeleteEntityResponse>
  [IPC_INVOKE_CHANNELS.cardsList]: InvokeSpec<ListCardsRequest, KnowledgeCard[]>
  [IPC_INVOKE_CHANNELS.cardsSearch]: InvokeSpec<SearchCardsRequest, CardSearchResult[]>
  [IPC_INVOKE_CHANNELS.cardsCreate]: InvokeSpec<CreateCardRequest, KnowledgeCard>
  [IPC_INVOKE_CHANNELS.cardsUpdate]: InvokeSpec<UpdateCardRequest, KnowledgeCard>
  [IPC_INVOKE_CHANNELS.cardsDelete]: InvokeSpec<DeleteCardRequest, DeleteEntityResponse>
  [IPC_INVOKE_CHANNELS.agentStartTurn]: InvokeSpec<AgentTurnRequest, StartAgentTurnResponse>
  [IPC_INVOKE_CHANNELS.agentCancelTurn]: InvokeSpec<CancelAgentTurnRequest, CancelAgentTurnResponse>
  [IPC_INVOKE_CHANNELS.settingsGet]: InvokeSpec<void, AppSettings>
  [IPC_INVOKE_CHANNELS.settingsUpdate]: InvokeSpec<UpdateSettingsRequest, AppSettings>
}

export type IpcInvokeChannel = keyof IpcInvokeContract
export type IpcInvokeRequest<C extends IpcInvokeChannel> = IpcInvokeContract[C]['request']
export type IpcInvokeResponse<C extends IpcInvokeChannel> = IpcInvokeContract[C]['response']

export interface IpcEventContract {
  [IPC_EVENT_CHANNELS.agentStreamEvent]: AgentStreamPushEvent
}

export type IpcEventChannel = keyof IpcEventContract
export type IpcUnsubscribe = () => void

export interface SovaIpcApi {
  invoke<C extends IpcInvokeChannel>(
    channel: C,
    ...args: IpcInvokeRequest<C> extends void ? [] : [request: IpcInvokeRequest<C>]
  ): Promise<IpcResult<IpcInvokeResponse<C>>>
  on<C extends IpcEventChannel>(
    channel: C,
    listener: (payload: IpcEventContract[C]) => void,
  ): IpcUnsubscribe
}
