import type {
  Achievement, PortfolioItem, PortfolioPage, PortfolioQuery, SaveAchievement, RemoveAchievement,
  Material, MaterialQuery, ImpactQuery,
} from '../../shared/portfolio.ts'
import type { SpaceChange, SpaceOrganizer } from '../../shared/spaces.ts'
import type { Highlight } from '../../shared/annotation.ts'
import type { CourseSpace, DocumentAnchor, StudyDocument } from '../../shared/document.ts'
import type {
  CreateSpaceRequest,
  DeleteDocumentRequest,
  DeleteEntityResponse,
  DeleteHighlightRequest,
  DeleteSpaceRequest,
  ImportPdfRequest,
  ImportPdfResponse,
  IpcError,
  ListCardsRequest,
  ListDocumentsRequest,
  ListHighlightsByDocumentRequest,
  SearchCardsRequest,
  UpdateDocumentProgressRequest,
  UpdateHighlightRequest,
  CreateHighlightRequest,
  CreateCardRequest,
  UpdateCardRequest,
  DeleteCardRequest,
  CardSearchResult,
} from '../../shared/ipc.ts'
import type { KnowledgeCard } from '../../shared/knowledge.ts'
import type { TimelineQuery, TimelinePage, CalendarQuery, HomeSnapshot } from '../../shared/timeline.ts'

export interface SecretCommitOp {
  providerId: string
  /** null clears the provider secret; otherwise encrypted ciphertext bytes. */
  encryptedKey: Uint8Array | null
}

export interface DeleteSpaceStorageResult extends DeleteEntityResponse {
  deletedDocumentIds: string[]
}

export interface StorageRpcApi {
  listAchievements(request: PortfolioQuery): Promise<PortfolioPage>
  getAchievement(request: PortfolioItem): Promise<Achievement | null>
  saveAchievement(request: SaveAchievement): Promise<Achievement>
  deleteAchievement(request: RemoveAchievement): Promise<DeleteEntityResponse>
  findMaterials(request: MaterialQuery): Promise<Material[]>
  evidenceImpact(request: ImpactQuery): Promise<number>
  listSpaces(): Promise<CourseSpace[]>
  spaceOrganizer(): Promise<SpaceOrganizer>
  organizeSpace(request: SpaceChange): Promise<SpaceOrganizer>
  createSpace(request: CreateSpaceRequest): Promise<CourseSpace>
  deleteSpace(request: DeleteSpaceRequest): Promise<DeleteSpaceStorageResult>
  getDocumentFile(
    id: string,
  ): Promise<Pick<StudyDocument, 'id' | 'filePath' | 'contentHash'> | null>
  listDocuments(request: ListDocumentsRequest): Promise<StudyDocument[]>
  importPdf(request: ImportPdfRequest): Promise<ImportPdfResponse>
  updateDocumentProgress(request: UpdateDocumentProgressRequest): Promise<StudyDocument>
  deleteDocument(request: DeleteDocumentRequest): Promise<DeleteEntityResponse>
  requirePage(anchor: Pick<DocumentAnchor, 'documentId' | 'page'>): Promise<void>
  listHighlightsByDocument(request: ListHighlightsByDocumentRequest): Promise<Highlight[]>
  createHighlight(request: CreateHighlightRequest): Promise<Highlight>
  updateHighlight(request: UpdateHighlightRequest): Promise<Highlight>
  deleteHighlight(request: DeleteHighlightRequest): Promise<DeleteEntityResponse>
  listCards(request: ListCardsRequest & { day?: string }): Promise<KnowledgeCard[]>
  getCard(request: { cardId: string }): Promise<KnowledgeCard>
  timeline(request: TimelineQuery): Promise<TimelinePage>
  home(request: { day: string }): Promise<HomeSnapshot>
  calendar(request: CalendarQuery): Promise<string[]>
  searchCards(request: SearchCardsRequest): Promise<CardSearchResult[]>
  createCard(request: CreateCardRequest): Promise<KnowledgeCard>
  updateCard(request: UpdateCardRequest): Promise<KnowledgeCard>
  deleteCard(request: DeleteCardRequest): Promise<DeleteEntityResponse>
  setProviderSecret(providerId: string, encryptedKey: Uint8Array): Promise<void>
  getProviderSecret(providerId: string): Promise<Uint8Array | undefined>
  hasProviderSecret(providerId: string): Promise<boolean>
  listProviderSecrets(): Promise<string[]>
  deleteProviderSecret(providerId: string): Promise<void>
  stageSecretCommit(settingsHash: string, commitId: string, ops: SecretCommitOp[]): Promise<void>
  abortPendingSecretCommit(commitId: string): Promise<void>
  hasPendingSecretCommit(): Promise<boolean>
  pendingSecretCommitProviders(): Promise<string[]>
  finalizePendingSecretCommit(settingsHash: string): Promise<boolean>
  reconcilePendingSecrets(settingsHash: string | null): Promise<boolean>
}

export type StorageMethod = keyof StorageRpcApi

export interface StorageRpcRequestMessage {
  type: 'request'
  id: number
  method: StorageMethod
  args: unknown[]
}

export interface StorageRpcCloseMessage {
  type: 'close'
  id: number
}

export type StorageMainMessage = StorageRpcRequestMessage | StorageRpcCloseMessage

export type StorageRpcResponseMessage =
  | { type: 'response'; id: number; ok: true; result: unknown }
  | { type: 'response'; id: number; ok: false; error: IpcError }

export interface StorageRpcFatalMessage {
  type: 'fatal'
  error: IpcError
}

export type StorageWorkerMessage = StorageRpcResponseMessage | StorageRpcFatalMessage
