import { stat } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Worker } from 'node:worker_threads'
import { documentIdentity, hasPdfExtension, matchesDocument } from '../main/pdf-file.ts'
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

function abortError() {
  const error = new Error('Aborted')
  error.name = 'AbortError'
  return error
}

function throwIfAborted(signal?: AbortSignal) {
  if (signal?.aborted) throw abortError()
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
  maxChars: number,
) {
  let text = `《${documentTitle}》第 ${page} 页上下文（共 ${pageCount} 页）：\n`
  for (const item of pages) {
    text += `\n【第 ${item.page} 页】\n${item.text || '（本页未提取到可读文本，可能是扫描图片）'}\n`
  }
  if (text.length <= maxChars) return { text, truncated: false }
  return { text: text.slice(0, Math.max(0, maxChars)) + '\n…（内容已截断）', truncated: true }
}

/**
 * Reads page text around the document authorized for the current turn.
 * Never accepts filesystem paths or arbitrary document IDs; missing, encrypted,
 * or scanned files return structured fallback data instead of throwing.
 */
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
  throwIfAborted(signal)

  let fileRecord: Pick<StudyDocument, 'id' | 'filePath' | 'contentHash'> | null
  try {
    fileRecord = await storage.getDocumentFile(authorizedDocumentId)
  } catch {
    fileRecord = null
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
    const documents = await storage.listDocuments({})
    metadata = documents.find((item) => item.id === authorizedDocumentId)
  } catch {
    metadata = undefined
  }
  const documentTitle = metadata?.title?.trim() || '当前文档'
  const pageCount = Math.max(1, Math.trunc(metadata?.pageCount ?? 1) || 1)
  const page = clampPage(requestedPage, pageCount)
  const radius = options.radius === 1 ? 1 : 0
  const requestedPages: number[] = []
  for (let candidate = Math.max(1, page - radius); candidate <= Math.min(pageCount, page + radius); candidate++) {
    requestedPages.push(candidate)
  }

  const filePath = resolve(fileRecord.filePath)
  if (!hasPdfExtension(filePath)) {
    return baseResult('invalid', {
      documentId: authorizedDocumentId,
      documentTitle,
      page,
      pageCount,
      message: '文档文件类型无效，无法读取正文。',
    })
  }
  let identity
  try {
    identity = await documentIdentity(filePath)
  } catch {
    identity = null
  }
  if (!identity) {
    return baseResult('invalid', {
      documentId: authorizedDocumentId,
      documentTitle,
      page,
      pageCount,
      message: '文档文件缺失、路径不安全或已被替换，无法读取正文。',
    })
  }
  let matches = false
  try {
    matches = await matchesDocument(filePath, fileRecord.contentHash)
  } catch {
    matches = false
  }
  if (!matches) {
    return baseResult('invalid', {
      documentId: authorizedDocumentId,
      documentTitle,
      page,
      pageCount,
      message: '文档文件内容已变化或无法校验，请重新导入后再试。',
    })
  }
  throwIfAborted(signal)

  const assets = await resolvePdfAssets(options.assets)
  const outcome = await runPdfWorker(
    {
      filePath,
      pages: requestedPages,
      cMapUrl: assets.cMapUrl,
      standardFontDataUrl: assets.standardFontDataUrl,
      workerSrc: assets.workerSrc,
    },
    {
      workerUrl: options.workerUrl,
      signal,
      timeoutMs: options.timeoutMs ?? DEFAULT_PDF_TIMEOUT_MS,
    },
  ).catch((error: unknown) => {
    if (error instanceof Error && error.name === 'AbortError') throw error
    return { kind: 'error' as const }
  })
  throwIfAborted(signal)

  if (outcome.kind === 'timeout') {
    return baseResult('timeout', {
      documentId: authorizedDocumentId,
      documentTitle,
      page,
      pageCount,
      message: '读取文档上下文超时，请稍后重试。',
    })
  }
  if (outcome.kind === 'error' || !outcome.response.ok) {
    const reason = outcome.kind === 'response' && !outcome.response.ok ? outcome.response.reason : 'error'
    const status: PdfContextStatus =
      reason === 'encrypted'
        ? 'encrypted'
        : reason === 'invalid'
          ? 'invalid'
          : reason === 'empty'
            ? 'empty'
            : 'error'
    const message =
      status === 'encrypted'
        ? '该 PDF 已加密，无法读取正文。'
        : status === 'invalid'
          ? '文档文件缺失或已损坏，无法读取正文。'
          : '读取文档上下文失败，请稍后重试。'
    return baseResult(status, {
      documentId: authorizedDocumentId,
      documentTitle,
      page,
      pageCount,
      message,
    })
  }

  const workerPageCount = Math.max(1, outcome.response.pageCount || pageCount)
  const pages = outcome.response.pages.map((item) => ({ page: item.page, text: item.text.trim() }))
  const maxChars = Math.max(200, Math.trunc(options.maxChars ?? DEFAULT_PDF_MAX_CHARS))
  const formatted = formatContext(documentTitle, page, workerPageCount, pages, maxChars)
  if (!pages.some((item) => item.text.length > 0)) {
    return baseResult('empty', {
      documentId: authorizedDocumentId,
      documentTitle,
      page,
      pageCount: workerPageCount,
      pages,
      text: formatted.text,
      truncated: formatted.truncated,
      message: '未从该页提取到可读文本（可能是扫描版 PDF）。',
    })
  }
  return baseResult('ok', {
    documentId: authorizedDocumentId,
    documentTitle,
    page,
    pageCount: workerPageCount,
    pages,
    text: formatted.text,
    truncated: formatted.truncated,
  })
}
