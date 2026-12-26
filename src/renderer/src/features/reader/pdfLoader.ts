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
  // A browser Worker exposes no reliable exit event. Probe the event loop too,
  // so a silently closed port cannot leave the next page pending indefinitely.
  const ping = `self.addEventListener('message', e => {
    if (e.data === 'sova:ping') {
      e.stopImmediatePropagation()
      self.postMessage('sova:pong')
    }
  })\n`
  const url = URL.createObjectURL(
    new Blob([ping, await response.blob()], { type: 'text/javascript' }),
  )
  try {
    const port = new Worker(url, { type: 'module' })
    const worker = pdf.PDFWorker.create({ port })
    const lifetime = new AbortController()
    let awaiting = false
    let missed = 0
    const probe = window.setInterval(() => {
      if (document.hidden) {
        awaiting = false
        missed = 0
        return
      }
      if (awaiting) {
        missed++
        if (missed >= 3) crash()
        return
      }
      awaiting = true
      try {
        port.postMessage('sova:ping')
      } catch {
        crash()
      }
    }, 30000)
    function crash() {
      if (lifetime.signal.aborted) return
      window.clearInterval(probe)
      shared = undefined
      lifetime.abort(new Error('WORKER'))
      worker.destroy()
      port.terminate()
    }
    port.addEventListener('message', (event) => {
      if (event.data !== 'sova:pong') return
      awaiting = false
      missed = 0
    })
    for (const name of ['error', 'messageerror', 'close', 'exit'])
      port.addEventListener(name, crash)
    return { worker, signal: lifetime.signal, clients: 0, retire: crash }
  } finally {
    URL.revokeObjectURL(url)
  }
}

export const pdfErrors: Record<string, string> = {
  FILE_INVALID: '原文件链接或路径不可用，请使用真实本地路径重新导入，将自动修复路径并保留批注、高亮与卡片。',
  FILE_MODIFIED: '原 PDF 文件内容已被修改或替换，重新导入将作为新文档加入。',
  RANGE: '读取 PDF 分片失败，请检查原文件后重试。',
  FILE_MISSING: '原文件缺失或不可读，请检查文件位置与权限。',
  DOCUMENT_NOT_FOUND: '资料库中找不到此文档。',
  PASSWORD: '此 PDF 已加密，请先解除密码保护。',
  INVALID: 'PDF 文件已损坏或格式无效。',
  WORKER: '本地 PDF 引擎异常中断，请重试。',
}

export async function openPdfDocument(
  documentId: string,
  signal: AbortSignal,
  onFatalError?: (error: unknown) => void,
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
          throw new Error(response.headers.get('X-Sova-Pdf-Error') ?? 'RANGE')
        const bytes = new Uint8Array(await response.arrayBuffer())
        if (bytes.length !== end - begin) throw new Error('RANGE')
        if (!lifetime.aborted) range.onDataRange(begin, bytes)
      } catch (error) {
        if (lifetime.aborted) return
        failed.abort(error)
        // A failed byte request has no completion callback in PDF.js. Retire
        // its worker when unshared, without interrupting another open book.
        if (!engine.clients) engine.retire()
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
  engine.clients++
  let opened = false
  const aborted = new Promise<never>((_, reject) => {
    lifetime.addEventListener(
      'abort',
      () => {
        engine.clients--
        reject(lifetime.reason)
        void task.destroy().catch(() => {})
        if (opened && !signal.aborted) onFatalError?.(lifetime.reason)
      },
      { once: true },
    )
  })
  try {
    const proxy = await Promise.race([task.promise, aborted])
    lifetime.throwIfAborted()
    opened = true
    return proxy
  } catch (error) {
    failed.abort(error)
    if (error instanceof pdf.PasswordException) throw new Error('PASSWORD')
    if (error instanceof pdf.InvalidPDFException) throw new Error('INVALID')
    throw error
  }
}
