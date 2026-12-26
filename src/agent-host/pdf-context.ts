import { stat } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Worker } from 'node:worker_threads'
import type { StudyDocument } from '../shared/document.ts'
import type {
  PdfTextWorkerPage,
  PdfTextWorkerRequest,
  PdfTextWorkerResponse,
} from './pdf-text-protocol.ts'

export interface PdfAssetPaths {
  cMapUrl: string
  standardFontDataUrl: string
  workerSrc: string
}

export interface PdfContextStorage {
  getDocumentFile(
    id: string,
  ): Promise<Pick<StudyDocument, 'id' | 'filePath' | 'contentHash'> | null>
  listDocuments(request: { spaceId?: string }): Promise<StudyDocument[]>
}

export interface ReadPdfContextOptions {
  storage: PdfContextStorage
  /** Document authorized by the current turn; the only document this call may read. */
  authorizedDocumentId: string
  page: number
  radius?: number
  signal?: AbortSignal
  timeoutMs?: number
  maxChars?: number
  workerUrl?: URL
  assets?: Partial<PdfAssetPaths>
}

export type PdfContextStatus =
  | 'ok'
  | 'unauthorized'
  | 'not_found'
  | 'invalid'
  | 'encrypted'
  | 'empty'
  | 'timeout'
  | 'error'

export interface PdfContextResult {
  status: PdfContextStatus
  documentId: string
  documentTitle: string
  page: number
  pageCount: number
  pages: PdfTextWorkerPage[]
  text: string
  truncated: boolean
  message?: string
}

export const DEFAULT_PDF_TIMEOUT_MS = 10_000
export const DEFAULT_PDF_MAX_CHARS = 4_000
export const EMPTY_PAGE_NOTE = '（本页未提取到可读文本，可能是扫描图片）'
export const TRUNCATED_PAGE_NOTE = '（内容因长度限制已省略）'

function abortError() {
  const error = new Error('Aborted')
  error.name = 'AbortError'
  return error
}

export async function resolvePdfAssets(overrides?: Partial<PdfAssetPaths>): Promise<PdfAssetPaths> {
  const bundled = resolve(import.meta.dirname, 'pdfjs')
  const hasBundled = await stat(bundled).then(
    (info) => info.isDirectory(),
    () => false,
  )
  const dist = hasBundled ? bundled : resolve(import.meta.dirname, '../../node_modules/pdfjs-dist')
  // PDF.js validates factory URLs with a trailing slash; forward slashes work on Windows too.
  const factoryDir = (name: string) => `${join(dist, name).replaceAll('\\', '/')}/`
  const workerFile = hasBundled
    ? join(dist, 'worker', 'pdf.worker.min.mjs')
    : join(dist, 'legacy', 'build', 'pdf.worker.mjs')
  return {
    cMapUrl: factoryDir('cmaps'),
    standardFontDataUrl: factoryDir('standard_fonts'),
    workerSrc: pathToFileURL(workerFile).href,
    ...overrides,
  }
}

function defaultWorkerUrl(): URL {
  return pathToFileURL(join(import.meta.dirname, 'pdf-text-worker.js'))
}

type WorkerOutcome =
  | { kind: 'response'; response: PdfTextWorkerResponse }
  | { kind: 'timeout' }
  | { kind: 'error' }

function runPdfWorker(
  request: Omit<PdfTextWorkerRequest, 'type' | 'id'>,
  options: { workerUrl?: URL; signal?: AbortSignal; timeoutMs: number },
): Promise<WorkerOutcome> {
  return new Promise((resolvePromise, reject) => {
    if (options.signal?.aborted) {
      reject(abortError())
      return
    }
    let worker: Worker
    try {
      worker = new Worker(options.workerUrl ?? defaultWorkerUrl())
    } catch {
      resolvePromise({ kind: 'error' })
      return
    }
    let settled = false
    const finish = (outcome: WorkerOutcome | 'aborted') => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      options.signal?.removeEventListener('abort', onAbort)
      worker.removeAllListeners()
      worker.on('error', () => {})
      void worker.terminate().catch(() => {})
      if (outcome === 'aborted') reject(abortError())
      else resolvePromise(outcome)
    }
    const onAbort = () => finish('aborted')
    const timer = setTimeout(() => finish({ kind: 'timeout' }), Math.max(1, options.timeoutMs))
    timer.unref?.()
    options.signal?.addEventListener('abort', onAbort, { once: true })
    worker.on('message', (message: PdfTextWorkerResponse) => {
      if (!message || message.type !== 'result') return
      finish({ kind: 'response', response: message })
    })
    worker.on('error', () => finish({ kind: 'error' }))
    worker.on('exit', () => finish({ kind: 'error' }))
    worker.postMessage({ type: 'extract', id: 1, ...request } satisfies PdfTextWorkerRequest)
  })
}

function baseResult(
  status: PdfContextStatus,
  fields: Pick<PdfContextResult, 'documentId' | 'page'> & Partial<PdfContextResult>,
): PdfContextResult {
  return {
    status,
    documentId: fields.documentId,
    documentTitle: fields.documentTitle ?? '当前文档',
    page: fields.page,
    pageCount: fields.pageCount ?? 1,
    pages: fields.pages ?? [],
    text: fields.text ?? '',
    truncated: fields.truncated ?? false,
    ...(fields.message ? { message: fields.message } : {}),
  }
}

function clampPage(page: number, pageCount: number) {
  const count = Math.max(1, Math.trunc(pageCount) || 1)
  const value = Math.trunc(page)
  if (!Number.isFinite(value)) return 1
  return Math.min(Math.max(1, value), count)
}

function formatContext(
  documentTitle: string,
  page: number,
  pageCount: number,
  pages: PdfTextWorkerPage[],
) {
  let text = `《${documentTitle}》第 ${page} 页上下文（共 ${pageCount} 页）：\n`
  for (const item of pages) {
    const body =
      item.text ||
      (item.truncated ? TRUNCATED_PAGE_NOTE : EMPTY_PAGE_NOTE)
    text += `\n【第 ${item.page} 页】\n${body}\n`
  }
  return text
}

function contentBudget(
  documentTitle: string,
  page: number,
  pageCount: number,
  requestedPages: number[],
  maxChars: number,
) {
  const header = `《${documentTitle}》第 ${page} 页上下文（共 ${pageCount} 页）：\n`
  const pageHeaders = requestedPages.reduce(
    (sum, item) => sum + `\n【第 ${item} 页】\n\n`.length,
    0,
  )
  const reservePerPage = Math.max(EMPTY_PAGE_NOTE.length, TRUNCATED_PAGE_NOTE.length) + 2
  return Math.max(
    100,
    maxChars - header.length - pageHeaders - reservePerPage * requestedPages.length,
  )
}

/**
 * Reads page text around the document authorized for the current turn.
 * Path identity, one-time read, content hash verification and PDF.js extraction all
 * happen on the same byte buffer inside a disposable worker controlled by the turn's
 * timeout and AbortSignal. Missing, encrypted, or scanned files return structured
 * fallback data instead of throwing.
 */
class PdfDeadlineError extends Error {
  constructor() {
    super('PDF context timeout')
    this.name = 'PdfDeadlineError'
  }
}

function abortable<T>(
  promise: Promise<T>,
  signal: AbortSignal,
  timedOut: () => boolean,
): Promise<T> {
  if (signal.aborted) {
    return Promise.reject(timedOut() ? new PdfDeadlineError() : abortError())
  }
  return new Promise<T>((resolvePromise, reject) => {
    const onAbort = () => {
      cleanup()
      reject(timedOut() ? new PdfDeadlineError() : abortError())
    }
    const cleanup = () => signal.removeEventListener('abort', onAbort)
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (value) => {
        cleanup()
        resolvePromise(value)
      },
      (error: unknown) => {
        cleanup()
        reject(error)
      },
    )
  })
}

export async function readPdfContext(options: ReadPdfContextOptions): Promise<PdfContextResult> {
  const { storage, authorizedDocumentId, signal } = options
  const requestedPage = Number.isFinite(options.page) ? Math.trunc(options.page) : 1
  if (!authorizedDocumentId) {
    return baseResult('unauthorized', {
      documentId: '',
      page: Math.max(1, requestedPage),
      message: '当前对话未绑定可读取的文档。',
    })
  }

  const totalTimeoutMs = Math.max(1, options.timeoutMs ?? DEFAULT_PDF_TIMEOUT_MS)
  const deadline = Date.now() + totalTimeoutMs
  let timedOut = false
  const controller = new AbortController()
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, totalTimeoutMs)
  timer.unref?.()
  const onExternalAbort = () => controller.abort(signal?.reason)
  if (signal?.aborted) onExternalAbort()
  else signal?.addEventListener('abort', onExternalAbort, { once: true })
  const checkAbort = () => {
    if (!controller.signal.aborted) return
    if (timedOut) throw new PdfDeadlineError()
    throw abortError()
  }
  let documentTitle = '当前文档'
  let pageCount = 1
  let page = Math.max(1, requestedPage)
  const timeoutResult = () =>
    baseResult('timeout', {
      documentId: authorizedDocumentId,
      documentTitle,
      page,
      pageCount,
      message: '读取文档上下文超时，请稍后重试。',
    })

  try {
    checkAbort()
    let fileRecord: Pick<StudyDocument, 'id' | 'filePath' | 'contentHash'> | null
    try {
      fileRecord = await abortable(
        storage.getDocumentFile(authorizedDocumentId),
        controller.signal,
        () => timedOut,
      )
    } catch (error) {
      checkAbort()
      if (timedOut) throw new PdfDeadlineError()
      fileRecord = null
      void error
    }
    if (!fileRecord || fileRecord.id !== authorizedDocumentId) {
      return baseResult('not_found', {
        documentId: authorizedDocumentId,
        page: Math.max(1, requestedPage),
        message: '未找到当前文档，可能已被删除或移动。',
      })
    }
    let metadata: StudyDocument | undefined
    try {
      const documents = await abortable(
        storage.listDocuments({}),
        controller.signal,
        () => timedOut,
      )
      metadata = documents.find((item) => item.id === authorizedDocumentId)
    } catch (error) {
      checkAbort()
      if (timedOut) throw new PdfDeadlineError()
      metadata = undefined
      void error
    }
    documentTitle = metadata?.title?.trim() || '当前文档'
    pageCount = Math.max(1, Math.trunc(metadata?.pageCount ?? 1) || 1)
    page = clampPage(requestedPage, pageCount)
    const radius = options.radius === 1 ? 1 : 0
    const requestedPages: number[] = []
    for (
      let candidate = Math.max(1, page - radius);
      candidate <= Math.min(pageCount, page + radius);
      candidate++
    ) {
      requestedPages.push(candidate)
    }

    const effectiveMaxChars = Math.max(200, Math.trunc(options.maxChars ?? DEFAULT_PDF_MAX_CHARS))
    const budget = contentBudget(documentTitle, page, pageCount, requestedPages, effectiveMaxChars)
    const assets = await abortable(resolvePdfAssets(options.assets), controller.signal, () => timedOut)
    checkAbort()
    let outcome: WorkerOutcome
    try {
      outcome = await runPdfWorker(
        {
          filePath: resolve(fileRecord.filePath),
          expectedHash: fileRecord.contentHash,
          pages: requestedPages,
          targetPage: page,
          maxChars: budget,
          cMapUrl: assets.cMapUrl,
          standardFontDataUrl: assets.standardFontDataUrl,
          workerSrc: assets.workerSrc,
        },
        {
          workerUrl: options.workerUrl,
          signal: controller.signal,
          timeoutMs: Math.max(1, deadline - Date.now()),
        },
      )
    } catch (error) {
      if (timedOut) throw new PdfDeadlineError()
      if (error instanceof Error && error.name === 'AbortError') throw error
      outcome = { kind: 'error' }
    }
    checkAbort()
    if (timedOut) throw new PdfDeadlineError()

    if (outcome.kind === 'timeout') {
      return timeoutResult()
    }
    if (outcome.kind === 'error' || !outcome.response.ok) {
      const reason =
        outcome.kind === 'response' && !outcome.response.ok ? outcome.response.reason : 'error'
      let status: PdfContextStatus = 'error'
      let message = '读取文档上下文失败，请稍后重试。'
      if (reason === 'encrypted') {
        status = 'encrypted'
        message = '该 PDF 已加密，无法读取正文。'
      } else if (reason === 'unsafe' || reason === 'missing') {
        status = 'invalid'
        message = '文档文件缺失、路径不安全或已被替换，无法读取正文。'
      } else if (reason === 'modified') {
        status = 'invalid'
        message = '文档文件内容已变化或无法校验，请重新导入后再试。'
      } else if (reason === 'invalid') {
        status = 'invalid'
        message = '文档文件缺失或已损坏，无法读取正文。'
      } else if (reason === 'empty') {
        status = 'empty'
        message = '未从该页提取到可读文本（可能是扫描版 PDF）。'
      }
      return baseResult(status, {
        documentId: authorizedDocumentId,
        documentTitle,
        page,
        pageCount,
        message,
      })
    }

    const workerPageCount = Math.max(1, outcome.response.pageCount || pageCount)
    const pages: PdfTextWorkerPage[] = outcome.response.pages.map((item) => ({
      page: item.page,
      text: item.text.trim(),
      truncated: item.truncated === true,
    }))
    const text = formatContext(documentTitle, page, workerPageCount, pages)
    if (!pages.some((item) => item.text.length > 0)) {
      return baseResult('empty', {
        documentId: authorizedDocumentId,
        documentTitle,
        page,
        pageCount: workerPageCount,
        pages,
        text,
        truncated: outcome.response.truncated,
        message: '未从该页提取到可读文本（可能是扫描版 PDF）。',
      })
    }
    return baseResult('ok', {
      documentId: authorizedDocumentId,
      documentTitle,
      page,
      pageCount: workerPageCount,
      pages,
      text,
      truncated: outcome.response.truncated,
    })
  } catch (error) {
    if (error instanceof PdfDeadlineError || timedOut) return timeoutResult()
    throw error
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', onExternalAbort)
  }
}
