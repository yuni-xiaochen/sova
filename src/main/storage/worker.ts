import { parentPort, workerData } from 'node:worker_threads'
import type { IpcError } from '../../shared/ipc.ts'
import { RequestError } from '../ipc/result.ts'
import { StorageRepository } from './repository.ts'
import type {
  StorageMainMessage,
  StorageMethod,
  StorageRpcApi,
  StorageRpcFatalMessage,
  StorageRpcResponseMessage,
} from './rpc.ts'

const port = parentPort
if (!port) throw new Error('Storage worker requires a parent port')

function toIpcError(error: unknown): IpcError {
  if (error instanceof RequestError) return error.error
  return { code: 'STORAGE_ERROR', message: 'Storage operation failed' }
}

function send(message: StorageRpcResponseMessage | StorageRpcFatalMessage) {
  port!.postMessage(message)
}

function fatal(error: IpcError) {
  send({ type: 'fatal', error })
  port!.close()
}

const dbPath = (workerData as { dbPath?: unknown } | undefined)?.dbPath
if (typeof dbPath !== 'string' || !dbPath) {
  fatal({ code: 'STORAGE_ERROR', message: 'Storage worker misconfigured' })
} else {
  let repository: StorageRepository
  try {
    repository = new StorageRepository(dbPath)
  } catch {
    fatal({ code: 'STORAGE_ERROR', message: 'Cannot open local storage' })
    repository = undefined as never
  }

  if (repository) {
    type HandlerMap = {
      [M in StorageMethod]: (...args: Parameters<StorageRpcApi[M]>) => ReturnType<StorageRpcApi[M]>
    }
    const handlers: HandlerMap = {
      listAchievements: async (request) => repository.portfolio.listAchievements(request),
      getAchievement: async (request) => repository.portfolio.getAchievement(request),
      saveAchievement: async (request) => repository.portfolio.saveAchievement(request),
      deleteAchievement: async (request) => repository.portfolio.deleteAchievement(request),
      findMaterials: async (request) => repository.portfolio.findMaterials(request),
      evidenceImpact: async (request) => repository.portfolio.evidenceImpact(request),
      listSpaces: async () => repository.listSpaces(),
      spaceOrganizer: async () => repository.spaceOrganizer(),
      organizeSpace: async (request) => repository.organizeSpace(request),
      createSpace: async (request) => repository.createSpace(request),
      deleteSpace: async (request) => repository.deleteSpace(request),
      getDocumentFile: async (id) => repository.getDocumentFile(id),
      listDocuments: async (request) => repository.listDocuments(request),
      importPdf: (request) => repository.importPdf(request),
      updateDocumentProgress: async (request) => repository.updateDocumentProgress(request),
      deleteDocument: async (request) => repository.deleteDocument(request),
      requirePage: async (anchor) => repository.requirePage(anchor),
      listHighlightsByDocument: async (request) => repository.listHighlightsByDocument(request),
      createHighlight: async (request) => repository.createHighlight(request),
      updateHighlight: async (request) => repository.updateHighlight(request),
      deleteHighlight: async (request) => repository.deleteHighlight(request),
      listCards: async (request) => repository.listCards(request),
      getCard: async (request) => repository.getCard(request),
      timeline: async (request) => repository.timeline(request),
      home: async (request) => repository.home(request),
      calendar: async (request) => repository.calendar(request),
      searchCards: async (request) => repository.searchCards(request),
      createCard: async (request) => repository.createCard(request),
      updateCard: async (request) => repository.updateCard(request),
      deleteCard: async (request) => repository.deleteCard(request),
      setProviderSecret: async (providerId, encryptedKey) =>
        repository.setProviderSecret(providerId, encryptedKey),
      getProviderSecret: async (providerId) => repository.getProviderSecret(providerId),
      hasProviderSecret: async (providerId) => repository.hasProviderSecret(providerId),
      listProviderSecrets: async () => repository.listProviderSecrets(),
      deleteProviderSecret: async (providerId) =>
        repository.deleteProviderSecret(providerId),
      stageSecretCommit: async (settingsHash, commitId, ops) =>
        repository.stageSecretCommit(settingsHash, commitId, ops),
      abortPendingSecretCommit: async (commitId) =>
        repository.abortPendingSecretCommit(commitId),
      hasPendingSecretCommit: async () => repository.hasPendingSecretCommit(),
      pendingSecretCommitProviders: async () => repository.pendingSecretCommitProviders(),
      finalizePendingSecretCommit: async (settingsHash) =>
        repository.finalizePendingSecretCommit(settingsHash),
      reconcilePendingSecrets: async (settingsHash) =>
        repository.reconcilePendingSecrets(settingsHash),
    }

    port.on('message', (message: StorageMainMessage) => {
      if (message.type === 'close') {
        try {
          repository.close()
          send({ type: 'response', id: message.id, ok: true, result: null })
        } catch (error) {
          send({
            type: 'response',
            id: message.id,
            ok: false,
            error: { code: 'STORAGE_ERROR', message: 'Cannot close local storage' },
          })
        }
        setImmediate(() => port.close())
        return
      }
      if (message.type !== 'request') return
      const handler = handlers[message.method]
      if (!handler) {
        send({
          type: 'response',
          id: message.id,
          ok: false,
          error: { code: 'INVALID_INPUT', message: 'Unknown storage method' },
        })
        return
      }
      void Promise.resolve()
        .then(() => (handler as (...args: unknown[]) => unknown)(...message.args))
        .then(
          (result) => send({ type: 'response', id: message.id, ok: true, result }),
          (error) => send({ type: 'response', id: message.id, ok: false, error: toIpcError(error) }),
        )
    })
  }
}
