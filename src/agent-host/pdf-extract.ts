import { createHash } from 'node:crypto'
import { open } from 'node:fs/promises'
import { resolve } from 'node:path'
import { documentIdentity, hasPdfExtension } from '../main/pdf-file.ts'
import type {
  PdfTextWorkerFailureReason,
  PdfTextWorkerPage,
  PdfTextWorkerRequest,
  PdfTextWorkerResponse,
} from './pdf-text-protocol.ts'

export interface PdfTextItem {
  str?: string
  hasEOL?: boolean
}

export interface PdfPageLike {
  getTextContent(): Promise<{ items: PdfTextItem[] }>
  cleanup(): void
}

export interface PdfDocumentLike {
  numPages: number
  getPage(page: number): Promise<PdfPageLike>
}

export interface PdfLoadingTaskLike {
  promise: Promise<PdfDocumentLike>
  destroy(): Promise<void>
}

export interface PdfjsLike {
  GlobalWorkerOptions: { workerSrc: string }
  getDocument(options: Record<string, unknown>): PdfLoadingTaskLike
  PasswordException?: new (...args: never[]) => Error
  InvalidPDFException?: new (...args: never[]) => Error
}

const PDFJS_ENTRY = 'pdfjs-dist/legacy/build/pdf.mjs'
export const PDF_TRUNCATION_MARKER = '…（内容已截断）'

async function loadPdfjs(): Promise<PdfjsLike> {
  return (await import(/* @vite-ignore */ PDFJS_ENTRY)) as unknown as PdfjsLike
}

export function extractPageText(items: PdfTextItem[], maxRawChars: number): string {
  return extractPageTextWithOverflow(items, maxRawChars).text
}

function extractPageTextWithOverflow(
  items: PdfTextItem[],
  maxRawChars: number,
): { text: string; overflow: boolean } {
  let text = ''
  let overflow = false
  for (const item of items) {
    if (typeof item.str === 'string') text += item.str
    if (item.hasEOL) text += '\n'
    if (text.length > maxRawChars) {
      overflow = true
      break
    }
  }
  return {
    text: text
      .replace(/\r\n?/g, '\n')
      .replace(/[ \t]+\n/g, '\n')
      .replace(/[ \t]{2,}/g, ' ')
      .replace(/\n{3,}/g, '\n\n')
      .trim(),
    overflow,
  }
}

function trimPageText(raw: string, allowed: number, overflow: boolean) {
  if (!overflow && raw.length <= allowed) return { text: raw, truncated: false }
  if (allowed <= 0 || raw.length === 0) return { text: '', truncated: true }
  if (allowed <= PDF_TRUNCATION_MARKER.length) {
    return { text: raw.slice(0, allowed), truncated: true }
  }
  return {
    text: raw.slice(0, allowed - PDF_TRUNCATION_MARKER.length) + PDF_TRUNCATION_MARKER,
    truncated: true,
  }
}

/**
 * Allocates the character budget with the target page prioritized (at least ~70% when
 * neighbors exist, plus any unused share), then distributes the remainder fairly across
 * neighboring pages. Page array, formatted text, citations and stored details all use
 * this single trimmed result.
 */
export function trimPdfPages(
  rawPages: { page: number; text: string; overflow?: boolean }[],
  targetPage: number,
  maxChars: number,
): { pages: PdfTextWorkerPage[]; truncated: boolean } {
  const budget = Math.max(1, Math.trunc(maxChars) || 1)
  const allocations = new Map<number, number>()
  const demandOf = (item: { text: string; overflow?: boolean }) =>
    item.overflow ? budget : item.text.length
  const target = rawPages.find((item) => item.page === targetPage)
  const neighbors = rawPages.filter((item) => item.page !== targetPage)
  let remaining = budget
  if (target) {
    const targetShare = neighbors.length > 0 ? Math.ceil(budget * 0.7) : budget
    const allocated = Math.min(demandOf(target), targetShare)
    allocations.set(target.page, allocated)
    remaining -= allocated
  }
  const active = neighbors.filter((item) => demandOf(item) > 0)
  while (remaining > 0 && active.length > 0) {
    const needy = active.filter((item) => (allocations.get(item.page) ?? 0) < demandOf(item))
    if (needy.length === 0) break
    const share = Math.max(1, Math.floor(remaining / needy.length))
    let granted = false
    for (const item of needy) {
      if (remaining <= 0) break
      const current = allocations.get(item.page) ?? 0
      const available = demandOf(item) - current
      const grant = Math.min(available, share, remaining)
      if (grant > 0) {
        allocations.set(item.page, current + grant)
        remaining -= grant
        granted = true
      }
    }
    if (!granted) break
  }
  // Any budget left after neighbor allocation returns to the target page first.
  if (remaining > 0 && target) {
    const current = allocations.get(target.page) ?? 0
    const grant = Math.min(remaining, Math.max(0, demandOf(target) - current))
    if (grant > 0) {
      allocations.set(target.page, current + grant)
      remaining -= grant
    }
  }
  let truncated = false
  const pages = rawPages.map((item) => {
    const allocation = allocations.get(item.page) ?? 0
    const trimmed = trimPageText(item.text, allocation, item.overflow === true)
    if (trimmed.truncated) truncated = true
    return { page: item.page, text: trimmed.text, truncated: trimmed.truncated }
  })
  return { pages, truncated }
}

function hasCode(error: unknown, code: string) {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === code
}

class PdfExtractFailure extends Error {
  readonly reason: PdfTextWorkerFailureReason

  constructor(reason: PdfTextWorkerFailureReason) {
    super(reason)
    this.reason = reason
  }
}

function classifyFailure(error: unknown): PdfTextWorkerFailureReason {
  if (error instanceof PdfExtractFailure) return error.reason
  const name = error instanceof Error ? error.name : ''
  if (name === 'PasswordException') return 'encrypted'
  if (
    name === 'InvalidPDFException' ||
    name === 'FormatError' ||
    name === 'MissingPDFException' ||
    name === 'ResponseException'
  ) {
    return 'invalid'
  }
  if (hasCode(error, 'ENOENT') || hasCode(error, 'ENOTDIR')) return 'missing'
  if (hasCode(error, 'EACCES') || hasCode(error, 'EPERM')) return 'unsafe'
  return 'error'
}

export interface ExtractPdfOptions {
  loadPdfjs?: () => Promise<PdfjsLike>
}

/**
 * Verifies path identity (symlink / Windows junction rejection), reads the file once,
 * verifies the recording content hash over that exact byte buffer, and hands the same
 * verified buffer to PDF.js inside the worker. The parent turn's timeout/AbortSignal
 * controls the whole flow by terminating this worker.
 */
export async function extractPdfText(
  request: PdfTextWorkerRequest,
  options: ExtractPdfOptions = {},
): Promise<PdfTextWorkerResponse> {
  let loadingTask: PdfLoadingTaskLike | undefined
  try {
    const filePath = resolve(request.filePath)
    if (!hasPdfExtension(filePath)) throw new PdfExtractFailure('invalid')
    let identity: Awaited<ReturnType<typeof documentIdentity>>
    try {
      identity = await documentIdentity(filePath)
    } catch (error) {
      throw new PdfExtractFailure(hasCode(error, 'ENOENT') ? 'missing' : 'unsafe')
    }
    if (!identity) throw new PdfExtractFailure('unsafe')

    let bytes: Buffer
    let handle
    try {
      handle = await open(filePath, 'r')
    } catch (error) {
      throw new PdfExtractFailure(hasCode(error, 'ENOENT') ? 'missing' : 'unsafe')
    }
    try {
      const stats = await handle.stat()
      if (!stats.isFile()) throw new PdfExtractFailure('unsafe')
      if (stats.dev !== identity.dev || stats.ino !== identity.ino || stats.size !== identity.size) {
        throw new PdfExtractFailure('modified')
      }
      bytes = await handle.readFile()
    } finally {
      await handle.close().catch(() => {})
    }
    const after = await documentIdentity(filePath).catch(() => null)
    if (
      !after ||
      after.dev !== identity.dev ||
      after.ino !== identity.ino ||
      after.size !== identity.size
    ) {
      throw new PdfExtractFailure('modified')
    }
    if (bytes.length !== identity.size) throw new PdfExtractFailure('modified')
    const hash = createHash('sha256').update(bytes).digest('hex')
    if (hash !== request.expectedHash) throw new PdfExtractFailure('modified')

    const pdfjs = await (options.loadPdfjs ?? loadPdfjs)()
    pdfjs.GlobalWorkerOptions.workerSrc = request.workerSrc
    loadingTask = pdfjs.getDocument({
      data: new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength),
      cMapUrl: request.cMapUrl,
      cMapPacked: true,
      standardFontDataUrl: request.standardFontDataUrl,
      disableFontFace: true,
      useSystemFonts: false,
      isEvalSupported: false,
      useWorkerFetch: false,
      useWasm: false,
      verbosity: 0,
    })
    const document = await loadingTask.promise
    const pageCount = document.numPages
    const rawPages: { page: number; text: string; overflow?: boolean }[] = []
    const rawLimit = Math.max(1, Math.trunc(request.maxChars) || 1) + 1
    for (const pageNumber of request.pages) {
      if (!Number.isInteger(pageNumber) || pageNumber < 1 || pageNumber > pageCount) continue
      const page = await document.getPage(pageNumber)
      try {
        const content = await page.getTextContent()
        const extracted = extractPageTextWithOverflow(content.items, rawLimit)
        rawPages.push({
          page: pageNumber,
          text: extracted.text,
          overflow: extracted.overflow,
        })
      } finally {
        page.cleanup()
      }
    }
    const trimmed = trimPdfPages(rawPages, request.targetPage, request.maxChars)
    return {
      type: 'result',
      id: request.id,
      ok: true,
      pages: trimmed.pages,
      pageCount,
      truncated: trimmed.truncated,
    }
  } catch (error) {
    return { type: 'result', id: request.id, ok: false, reason: classifyFailure(error) }
  } finally {
    try {
      if (loadingTask) await loadingTask.destroy()
    } catch {
      // Always release PDF.js resources even if loadingTask teardown reports an error.
    }
  }
}
