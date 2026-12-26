import { readFile } from 'node:fs/promises'
import { parentPort } from 'node:worker_threads'
import type {
  PdfTextWorkerPage,
  PdfTextWorkerRequest,
  PdfTextWorkerResponse,
} from './pdf-text-protocol.ts'

interface PdfTextItem {
  str?: string
  hasEOL?: boolean
}

interface PdfPageLike {
  getTextContent(): Promise<{ items: PdfTextItem[] }>
  cleanup(): void
}

interface PdfDocumentLike {
  numPages: number
  getPage(page: number): Promise<PdfPageLike>
  destroy(): Promise<void>
}

interface PdfLoadingTaskLike {
  promise: Promise<PdfDocumentLike>
  destroy?(): Promise<void>
}

interface PdfjsLike {
  GlobalWorkerOptions: { workerSrc: string }
  getDocument(options: Record<string, unknown>): PdfLoadingTaskLike
  PasswordException?: new (...args: never[]) => Error
  InvalidPDFException?: new (...args: never[]) => Error
}

const PDFJS_ENTRY = 'pdfjs-dist/legacy/build/pdf.mjs'

async function loadPdfjs(): Promise<PdfjsLike> {
  return (await import(/* @vite-ignore */ PDFJS_ENTRY)) as unknown as PdfjsLike
}

function extractPageText(items: PdfTextItem[]): string {
  let text = ''
  for (const item of items) {
    if (typeof item.str === 'string') text += item.str
    if (item.hasEOL) text += '\n'
  }
  return text
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

function classifyFailure(error: unknown): PdfTextWorkerResponse & { ok: false } {
  const name = error instanceof Error ? error.name : ''
  const message = error instanceof Error ? error.message : String(error)
  if (name === 'PasswordException') {
    return { type: 'result', id: 0, ok: false, reason: 'encrypted', message }
  }
  if (
    name === 'InvalidPDFException' ||
    name === 'FormatError' ||
    name === 'MissingPDFException' ||
    name === 'ResponseException'
  ) {
    return { type: 'result', id: 0, ok: false, reason: 'invalid', message }
  }
  return { type: 'result', id: 0, ok: false, reason: 'error', message }
}

async function extract(request: PdfTextWorkerRequest): Promise<PdfTextWorkerResponse> {
  let pdfjs: PdfjsLike
  let loadingTask: PdfLoadingTaskLike | undefined
  let document: PdfDocumentLike | undefined
  try {
    const data = await readFile(request.filePath)
    pdfjs = await loadPdfjs()
    pdfjs.GlobalWorkerOptions.workerSrc = request.workerSrc
    loadingTask = pdfjs.getDocument({
      data: new Uint8Array(data.buffer, data.byteOffset, data.byteLength),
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
    document = await loadingTask.promise
    const pageCount = document.numPages
    const pages: PdfTextWorkerPage[] = []
    for (const pageNumber of request.pages) {
      if (!Number.isInteger(pageNumber) || pageNumber < 1 || pageNumber > pageCount) continue
      const page = await document.getPage(pageNumber)
      try {
        const content = await page.getTextContent()
        pages.push({ page: pageNumber, text: extractPageText(content.items) })
      } finally {
        page.cleanup()
      }
    }
    return { type: 'result', id: request.id, ok: true, pages, pageCount }
  } catch (error) {
    return { ...classifyFailure(error), id: request.id }
  } finally {
    try {
      if (document) await document.destroy()
      else if (loadingTask?.destroy) await loadingTask.destroy()
    } catch {
      // Always release the PDF worker state even when teardown reports an error.
    }
  }
}

const port = parentPort
if (!port) throw new Error('PDF text worker requires a parent port')

port.on('message', (message: PdfTextWorkerRequest) => {
  if (!message || message.type !== 'extract') return
  void extract(message).then(
    (response) => {
      port.postMessage(response satisfies PdfTextWorkerResponse)
    },
    () => {
      port.postMessage({
        type: 'result',
        id: message.id,
        ok: false,
        reason: 'error',
      } satisfies PdfTextWorkerResponse)
    },
  )
})
