import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { WorkerOptions } from 'node:worker_threads'
import { Worker } from 'node:worker_threads'
import { RequestError } from '../ipc/result.ts'
import type {
  StorageMainMessage,
  StorageMethod,
  StorageRpcApi,
  StorageWorkerMessage,
} from './rpc.ts'

export type StorageService = Omit<StorageRpcApi, 'getProviderSecret'> & {
  getProviderSecret(providerId: string): Promise<Buffer | undefined>
  close(timeoutMs?: number): Promise<void>
}

export interface StorageClientOptions {
  dbPath: string
  workerUrl?: URL
  workerOptions?: Omit<WorkerOptions, 'workerData'>
}

interface PendingRequest {
  resolve(value: unknown): void
  reject(error: RequestError): void
  settled: Promise<void>
}

function unavailable(message = 'Storage service unavailable') {
  return new RequestError({ code: 'STORAGE_ERROR', message })
}

function settleWithin<T>(promise: Promise<T>, ms: number): Promise<boolean> {
  return new Promise((resolve) => {
    let done = false
    const timer = setTimeout(() => {
      if (done) return
      done = true
      resolve(false)
    }, Math.max(0, ms))
    timer.unref?.()
    promise.then(
      () => {
        if (done) return
        done = true
        clearTimeout(timer)
        resolve(true)
      },
      () => {
        if (done) return
        done = true
        clearTimeout(timer)
        resolve(true)
      },
    )
  })
}

export function createStorageClient(options: StorageClientOptions): StorageService {
  const workerUrl =
    options.workerUrl ?? pathToFileURL(join(import.meta.dirname, 'storage-worker.js'))
  const pending = new Map<number, PendingRequest>()
  let nextId = 1
  let state: 'open' | 'closing' | 'closed' | 'failed' = 'open'
  let currentWorker: Worker | undefined
  let closePromise: Promise<void> | undefined
  let lastFailure = unavailable()

  function failAll(error: RequestError) {
    lastFailure = error
    const entries = [...pending.values()]
    pending.clear()
    for (const entry of entries) entry.reject(error)
  }

  function failWorker(worker: Worker, error: RequestError) {
    if (currentWorker === worker) {
      failAll(error)
      currentWorker = undefined
      if (state === 'open') state = 'failed'
    }
    void worker.terminate().catch(() => {})
  }

  function attachWorker(worker: Worker) {
    worker.on('message', (message: StorageWorkerMessage) => {
      if (currentWorker !== worker) return
      if (message.type === 'fatal') {
        failWorker(worker, new RequestError(message.error))
        return
      }
      if (message.type !== 'response') return
      const entry = pending.get(message.id)
      if (!entry) return
      pending.delete(message.id)
      if (message.ok) entry.resolve(message.result)
      else entry.reject(new RequestError(message.error))
    })

    worker.on('error', () => {
      if (currentWorker !== worker) return
      failWorker(worker, unavailable('Storage worker failed'))
    })

    worker.on('exit', () => {
      if (currentWorker !== worker) return
      failWorker(worker, unavailable('Storage worker stopped'))
    })
  }

  function spawnWorker(): Worker | undefined {
    try {
      const worker = new Worker(workerUrl, {
        ...options.workerOptions,
        workerData: { dbPath: options.dbPath },
      })
      currentWorker = worker
      attachWorker(worker)
      return worker
    } catch {
      currentWorker = undefined
      state = 'failed'
      lastFailure = unavailable('Storage worker unavailable')
      return undefined
    }
  }

  function ensureWorker(): Worker | undefined {
    if (state === 'closing' || state === 'closed') return undefined
    if (state === 'open' && currentWorker) return currentWorker
    state = 'open'
    lastFailure = unavailable()
    return spawnWorker()
  }

  // Start eagerly so initialization failures surface on the first request and
  // can be retried lazily without blocking desktop startup.
  spawnWorker()

  function call<M extends StorageMethod>(
    method: M,
    ...args: Parameters<StorageRpcApi[M]>
  ): Promise<Awaited<ReturnType<StorageRpcApi[M]>>> {
    const worker = ensureWorker()
    if (!worker) {
      return Promise.reject(
        state === 'closing' || state === 'closed'
          ? unavailable('Storage service is closing')
          : lastFailure,
      )
    }
    const id = nextId++
    let resolveSettled!: () => void
    const settled = new Promise<void>((resolve) => {
      resolveSettled = resolve
    })
    const promise = new Promise<unknown>((resolve, reject) => {
      pending.set(id, {
        resolve: (value) => {
          resolve(value)
          resolveSettled()
        },
        reject: (error) => {
          reject(error)
          resolveSettled()
        },
        settled,
      })
    })
    const message: StorageMainMessage = { type: 'request', id, method, args }
    try {
      worker.postMessage(message)
    } catch {
      failWorker(worker, unavailable('Storage worker stopped'))
    }
    return promise as Promise<Awaited<ReturnType<StorageRpcApi[M]>>>
  }

  function close(timeoutMs = 5000): Promise<void> {
    if (closePromise) return closePromise
    const wasFailed = state === 'failed'
    state = 'closing'
    closePromise = (async () => {
      const deadline = Date.now() + Math.max(0, timeoutMs)
      const remaining = () => Math.max(0, deadline - Date.now())
      let timedOut = false
      const pendingSettled = [...pending.values()].map((entry) => entry.settled)
      if (pendingSettled.length > 0) {
        const settled = await settleWithin(Promise.allSettled(pendingSettled), remaining())
        if (!settled) {
          timedOut = true
          failAll(unavailable('Storage service close timed out'))
        }
      }
      if (!timedOut && !wasFailed && currentWorker) {
        const worker = currentWorker
        const id = nextId++
        let resolveClose!: () => void
        const closeDone = new Promise<void>((resolve) => {
          resolveClose = resolve
        })
        pending.set(id, {
          resolve: () => resolveClose(),
          reject: () => resolveClose(),
          settled: closeDone,
        })
        const message: StorageMainMessage = { type: 'close', id }
        try {
          worker.postMessage(message)
        } catch {
          failWorker(worker, unavailable('Storage worker stopped'))
          resolveClose()
        }
        const settled = await settleWithin(closeDone, remaining())
        if (!settled) {
          timedOut = true
          failAll(unavailable('Storage service close timed out'))
        }
      }
      if (pending.size > 0) {
        failAll(unavailable(timedOut ? 'Storage service close timed out' : 'Storage service is closing'))
      }
      const worker = currentWorker
      currentWorker = undefined
      if (worker) {
        await settleWithin(
          worker.terminate().catch(() => 0),
          remaining(),
        )
      }
      state = 'closed'
    })()
    return closePromise
  }

  return {
    listSpaces: () => call('listSpaces'),
    spaceOrganizer: () => call('spaceOrganizer'),
    organizeSpace: (request) => call('organizeSpace', request),
    createSpace: (request) => call('createSpace', request),
    deleteSpace: (request) => call('deleteSpace', request),
    getDocumentFile: (id) => call('getDocumentFile', id),
    listDocuments: (request) => call('listDocuments', request),
    importPdf: (request) => call('importPdf', request),
    updateDocumentProgress: (request) => call('updateDocumentProgress', request),
    deleteDocument: (request) => call('deleteDocument', request),
    requirePage: (anchor) => call('requirePage', anchor),
    listHighlightsByDocument: (request) => call('listHighlightsByDocument', request),
    createHighlight: (request) => call('createHighlight', request),
    updateHighlight: (request) => call('updateHighlight', request),
    deleteHighlight: (request) => call('deleteHighlight', request),
    listCards: (request) => call('listCards', request),
    getCard: (request) => call('getCard', request),
    listAchievements: (request) => call('listAchievements', request),
    getAchievement: (request) => call('getAchievement', request),
    saveAchievement: (request) => call('saveAchievement', request),
    deleteAchievement: (request) => call('deleteAchievement', request),
    findMaterials: (request) => call('findMaterials', request),
    evidenceImpact: (request) => call('evidenceImpact', request),
    timeline: (request) => call('timeline', request),
    home: (request) => call('home', request),
    calendar: (request) => call('calendar', request),
    searchCards: (request) => call('searchCards', request),
    createCard: (request) => call('createCard', request),
    updateCard: (request) => call('updateCard', request),
    deleteCard: (request) => call('deleteCard', request),
    setProviderSecret: (providerId, encryptedKey) => call('setProviderSecret', providerId, encryptedKey),
    getProviderSecret: async (providerId) => {
      const raw = await call('getProviderSecret', providerId)
      return raw ? Buffer.from(raw) : undefined
    },
    hasProviderSecret: (providerId) => call('hasProviderSecret', providerId),
    listProviderSecrets: () => call('listProviderSecrets'),
    deleteProviderSecret: (providerId) => call('deleteProviderSecret', providerId),
    stageSecretCommit: (settingsHash, commitId, ops) =>
      call('stageSecretCommit', settingsHash, commitId, ops),
    abortPendingSecretCommit: (commitId) => call('abortPendingSecretCommit', commitId),
    hasPendingSecretCommit: () => call('hasPendingSecretCommit'),
    pendingSecretCommitProviders: () => call('pendingSecretCommitProviders'),
    finalizePendingSecretCommit: (settingsHash) => call('finalizePendingSecretCommit', settingsHash),
    reconcilePendingSecrets: (settingsHash) => call('reconcilePendingSecrets', settingsHash),
    close,
  }
}
