import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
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
  close(): Promise<void>
}

export interface StorageClientOptions {
  dbPath: string
  workerUrl?: URL
  workerOptions?: Omit<import('node:worker_threads').WorkerOptions, 'workerData'>
}

interface PendingRequest {
  resolve(value: unknown): void
  reject(error: RequestError): void
  settled: Promise<void>
}

function unavailable(message = 'Storage service unavailable') {
  return new RequestError({ code: 'STORAGE_ERROR', message })
}

export function createStorageClient(options: StorageClientOptions): StorageService {
  const workerUrl =
    options.workerUrl ?? pathToFileURL(join(import.meta.dirname, 'storage-worker.js'))
  const worker = new Worker(workerUrl, {
    ...options.workerOptions,
    workerData: { dbPath: options.dbPath },
  })

  const pending = new Map<number, PendingRequest>()
  let nextId = 1
  let state: 'open' | 'closing' | 'closed' | 'failed' = 'open'
  let terminatedByClient = false
  let closePromise: Promise<void> | undefined
  let lastFailure = unavailable()

  function failAll(error: RequestError) {
    lastFailure = error
    const entries = [...pending.values()]
    pending.clear()
    for (const entry of entries) entry.reject(error)
  }

  worker.on('message', (message: StorageWorkerMessage) => {
    if (message.type === 'fatal') {
      failAll(new RequestError(message.error))
      if (state === 'open') state = 'failed'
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
    failAll(unavailable('Storage worker failed'))
    if (state === 'open') state = 'failed'
  })

  worker.on('exit', () => {
    if (pending.size > 0) failAll(unavailable('Storage worker stopped'))
    if (!terminatedByClient && state === 'open') state = 'failed'
  })

  function call<M extends StorageMethod>(
    method: M,
    ...args: Parameters<StorageRpcApi[M]>
  ): Promise<Awaited<ReturnType<StorageRpcApi[M]>>> {
    if (state !== 'open') {
      return Promise.reject(
        state === 'closing' ? unavailable('Storage service is closing') : lastFailure,
      )
    }
    const id = nextId++
    let resolveSettled!: () => void
    const settled = new Promise<void>((resolve) => {
      resolveSettled = resolve
    })
    let rejectEntry!: (error: RequestError) => void
    const promise = new Promise<unknown>((resolve, reject) => {
      const entry: PendingRequest = {
        resolve: (value) => {
          resolve(value)
          resolveSettled()
        },
        reject: (error) => {
          reject(error)
          resolveSettled()
        },
        settled,
      }
      rejectEntry = entry.reject
      pending.set(id, entry)
    })
    const message: StorageMainMessage = { type: 'request', id, method, args }
    try {
      worker.postMessage(message)
    } catch {
      pending.delete(id)
      rejectEntry(unavailable('Storage worker stopped'))
    }
    return promise as Promise<Awaited<ReturnType<StorageRpcApi[M]>>>
  }

  function close(): Promise<void> {
    if (closePromise) return closePromise
    const failed = state === 'failed'
    state = 'closing'
    closePromise = (async () => {
      await Promise.allSettled([...pending.values()].map((entry) => entry.settled))
      if (failed) {
        terminatedByClient = true
        await worker.terminate().catch(() => {})
        state = 'closed'
        return
      }
      const id = nextId++
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          pending.delete(id)
          resolve()
        }, 5000)
        timer.unref()
        let resolveSettled!: () => void
        const settled = new Promise<void>((settle) => {
          resolveSettled = settle
        })
        pending.set(id, {
          resolve: () => {
            clearTimeout(timer)
            resolve()
            resolveSettled()
          },
          reject: () => {
            clearTimeout(timer)
            resolve()
            resolveSettled()
          },
          settled,
        })
        const message: StorageMainMessage = { type: 'close', id }
        try {
          worker.postMessage(message)
        } catch {
          clearTimeout(timer)
          pending.delete(id)
          resolve()
          resolveSettled()
        }
      })
      terminatedByClient = true
      await worker.terminate().catch(() => {})
      state = 'closed'
    })()
    return closePromise
  }

  return {
    listSpaces: () => call('listSpaces'),
    createSpace: (request) => call('createSpace', request),
    deleteSpace: (request) => call('deleteSpace', request),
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
    close,
  }
}
