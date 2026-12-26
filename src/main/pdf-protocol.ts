import { createReadStream } from 'node:fs'
import { open, stat } from 'node:fs/promises'
import { extname, resolve, sep } from 'node:path'
import { createFileVerifier, documentIdentity } from './pdf-file.ts'
import type { StorageRpcApi } from './storage/rpc.ts'

export const SOVA_PDF_SCHEME = 'sova-pdf'
export const SOVA_PDF_PRIVILEGES = {
  standard: true,
  secure: true,
  supportFetchAPI: true,
  stream: true,
  corsEnabled: true,
}

const buckets = ['cmaps', 'standard_fonts', 'wasm', 'worker']
const extensions = ['.bcmap', '.pfb', '.ttf', '.otf', '.wasm', '.mjs', '.js']
const octets = 'application/octet-stream'

export function parsePdfUrl(url: string) {
  const doc = /^sova-pdf:\/\/doc\/([A-Za-z0-9_-]+)$/.exec(url)
  if (doc) return { kind: 'doc' as const, id: doc[1] }
  const asset = /^sova-pdf:\/\/assets\/([a-z_]+)\/([A-Za-z0-9._-]+)$/.exec(url)
  if (!asset) return null
  const [, bucket, name] = asset
  if (!buckets.includes(bucket) || name.includes('..') || !extensions.includes(extname(name)))
    return null
  return { kind: 'asset' as const, bucket, name }
}

export function parseRange(header: string, size: number) {
  const match = /^bytes=(\d*)-(\d*)$/i.exec(header)
  if (!match || !size || (!match[1] && !match[2])) return null
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]))
  const end = match[1] && match[2] ? Math.min(size - 1, Number(match[2])) : size - 1
  return start <= end ? { start, end } : null
}

async function assetRoot(bucket: string) {
  const output = resolve(import.meta.dirname, 'pdfjs')
  if (
    await stat(output).then(
      (s) => s.isDirectory(),
      () => false,
    )
  )
    return resolve(output, bucket)
  return resolve(
    import.meta.dirname,
    '../../node_modules/pdfjs-dist',
    bucket === 'worker' ? 'build' : bucket,
  )
}

export function assetPath(root: string, name: string) {
  const file = resolve(root, name)
  return file.startsWith(resolve(root) + sep) ? file : null
}

function mime(name: string) {
  if (/\.m?js$/.test(name)) return 'text/javascript; charset=utf-8'
  return name.endsWith('.wasm') ? 'application/wasm' : octets
}

// Pull one chunk at a time so a slow consumer cannot buffer the entire PDF in main.
export function fileBody(stream: ReturnType<typeof createReadStream>, signal: AbortSignal) {
  const iterator = stream[Symbol.asyncIterator]()
  const destroy = () => {
    stream.destroy()
  }
  stream.once('close', () => signal.removeEventListener('abort', destroy))
  signal.addEventListener('abort', destroy, { once: true })
  if (signal.aborted) destroy()
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const chunk = await iterator.next()
        if (chunk.done) controller.close()
        else controller.enqueue(chunk.value)
      } catch {
        controller.error(new Error('PDF stream closed'))
      }
    },
    cancel: destroy,
  })
}

export function createPdfHandler(
  storage: Pick<StorageRpcApi, 'getDocumentFile'>,
  devOrigin?: string,
  verify = createFileVerifier(),
) {
  return async (request: Request): Promise<Response> => {
    const { method, signal } = request
    const origin = request.headers.get('Origin')
    const headers = new Headers({
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Access-Control-Expose-Headers':
        'Accept-Ranges, Content-Range, Content-Length, X-Sova-Pdf-Error',
      Vary: 'Origin',
    })
    function error(status: number, reason?: string) {
      if (reason) headers.set('X-Sova-Pdf-Error', reason)
      return new Response(null, { status, headers })
    }
    if (origin && origin !== 'null' && origin !== 'file://' && origin !== devOrigin)
      return error(403)
    headers.set('Access-Control-Allow-Origin', origin || 'null')
    if (method !== 'GET' && method !== 'HEAD') {
      headers.set('Allow', 'GET, HEAD')
      return error(405)
    }
    const route = parsePdfUrl(request.url)
    if (!route) return error(400)
    const missing = () => error(404, route.kind === 'doc' ? 'FILE_MISSING' : undefined)
    const invalid = () => error(409, 'FILE_INVALID')
    const modified = () => error(409, 'FILE_MODIFIED')
    let expected: string | undefined
    let path: string
    if (route.kind === 'doc') {
      const record = await storage.getDocumentFile(route.id).catch(() => undefined)
      if (record === undefined) return error(503)
      if (!record || record.id !== route.id) return error(404, 'DOCUMENT_NOT_FOUND')
      expected = record.contentHash
      path = resolve(record.filePath)
      if (extname(path).toLowerCase() !== '.pdf') return invalid()
      headers.set('Content-Type', 'application/pdf')
    } else {
      const file = assetPath(await assetRoot(route.bucket), route.name)
      if (!file) return error(400)
      path = file
      headers.set('Content-Type', mime(route.name))
    }
    try {
      const before = route.kind === 'doc' ? await documentIdentity(path) : await stat(path)
      if (!before?.isFile()) return route.kind === 'doc' ? invalid() : missing()
      const handle = await open(path, 'r')
      let handedOff = false
      try {
        if (route.kind === 'doc') {
          const problem = expected
            ? await verify(path, before, handle, expected, signal)
            : 'FILE_MODIFIED'
          if (problem === 'FILE_INVALID') return invalid()
          if (problem === 'FILE_MODIFIED') return modified()
        }
        const info = await handle.stat()
        if (!info.isFile()) return missing()
        const { size } = info
        headers.set('Accept-Ranges', 'bytes')
        const range = request.headers.get('Range')
        const bytes = range === null ? { start: 0, end: size - 1 } : parseRange(range, size)
        if (!bytes) {
          headers.set('Content-Range', 'bytes */' + size)
          return error(416)
        }
        const { start, end } = bytes
        headers.set('Content-Length', String(end - start + 1))
        if (range) headers.set('Content-Range', `bytes ${start}-${end}/${size}`)
        const init = { status: range ? 206 : 200, headers }
        if (method === 'HEAD' || !size) return new Response(null, init)
        const stream = createReadStream(path, { fd: handle, start, end })
        const body = fileBody(stream, signal)
        handedOff = true
        return new Response(body, init)
      } finally {
        if (!handedOff) await handle.close()
      }
    } catch {
      return missing()
    }
  }
}
