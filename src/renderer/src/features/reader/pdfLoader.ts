import type { PDFDocumentProxy } from 'pdfjs-dist'

type PdfModule = typeof import('pdfjs-dist')
let modulePromise: Promise<PdfModule> | undefined
export function loadPdfJs() {
  return (modulePromise ??= import('pdfjs-dist').catch((error) => {
    modulePromise = undefined
    throw error
  }))
}

const assets = 'sova-pdf://assets/'
let shared: ReturnType<typeof createWorker> | undefined

async function createWorker(pdf: PdfModule) {
  const response = await fetch(assets + 'worker/pdf.worker.min.mjs')
  if (!response.ok) throw new Error('WORKER')
  const url = URL.createObjectURL(await response.blob())
  try {
    const port = new Worker(url, { type: 'module' })
    const worker = pdf.PDFWorker.create({ port })
    const lifetime = new AbortController()
    port.addEventListener(
      'error',
      () => {
        shared = undefined
        lifetime.abort(new Error('WORKER'))
        worker.destroy()
        port.terminate()
      },
      { once: true },
    )
    return { worker, signal: lifetime.signal }
  } finally {
    URL.revokeObjectURL(url)
  }
}

export const pdfErrors: Record<string, string> = {
  FILE_MISSING: '原文件缺失或不可读，请检查文件位置与权限。',
  DOCUMENT_NOT_FOUND: '资料库中找不到此文档。',
  PASSWORD: '此 PDF 已加密，请先解除密码保护。',
  INVALID: 'PDF 文件已损坏或格式无效。',
  WORKER: '无法启动本地 PDF 引擎。',
}

export async function openPdfDocument(
  documentId: string,
  signal: AbortSignal,
): Promise<PDFDocumentProxy> {
  const url = 'sova-pdf://doc/' + encodeURIComponent(documentId)
  const head = await fetch(url, { method: 'HEAD', signal })
  if (!head.ok) throw new Error(head.headers.get('X-Sova-Pdf-Error') ?? 'LOAD')
  const length = Number(head.headers.get('Content-Length'))
  if (!length) throw new Error('INVALID')
  const pdf = await loadPdfJs()
  signal.throwIfAborted()
  const engine = await (shared ??= createWorker(pdf).catch((error) => {
    shared = undefined
    throw error
  }))
  const failed = new AbortController()
  const lifetime = AbortSignal.any([signal, engine.signal, failed.signal])
  lifetime.throwIfAborted()

  // PDF.js only enables its built-in range reader on HTTP(S). Supply the same
  // byte ranges over the private scheme without buffering large books in XHR.
  const chunkSize = 256 * 1024
  const range = length > chunkSize ? new pdf.PDFDataRangeTransport(length, null, true) : undefined
  if (range) {
    range.requestDataRange = async (begin, end) => {
      try {
        const response = await fetch(url, {
          headers: { Range: `bytes=${begin}-${end - 1}` },
          signal: lifetime,
        })
        if (response.status !== 206)
          throw new Error(response.headers.get('X-Sova-Pdf-Error') ?? 'LOAD')
        const bytes = new Uint8Array(await response.arrayBuffer())
        if (bytes.length !== end - begin) throw new Error('INVALID')
        if (!lifetime.aborted) range.onDataRange(begin, bytes)
      } catch (error) {
        failed.abort(error)
      }
    }
  }
  const task = pdf.getDocument({
    url,
    worker: engine.worker,
    range,
    rangeChunkSize: chunkSize,
    cMapUrl: assets + 'cmaps/',
    cMapPacked: true,
    standardFontDataUrl: assets + 'standard_fonts/',
    wasmUrl: assets + 'wasm/',
    disableStream: false,
    disableRange: false,
    disableWorkerRendering: true,
    useWorkerFetch: true,
  })
  const aborted = new Promise<never>((_, reject) => {
    lifetime.addEventListener(
      'abort',
      () => {
        reject(lifetime.reason)
        void task.destroy().catch(() => {})
      },
      { once: true },
    )
  })
  try {
    return await Promise.race([task.promise, aborted])
  } catch (error) {
    failed.abort(error)
    if (error instanceof pdf.PasswordException) throw new Error('PASSWORD')
    if (error instanceof pdf.InvalidPDFException) throw new Error('INVALID')
    throw error
  }
}
