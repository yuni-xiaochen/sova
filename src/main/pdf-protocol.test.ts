import { createHash } from 'node:crypto'
import { lstat, open, symlink, writeFile, mkdir, realpath, rename } from 'node:fs/promises'
import type { FileHandle } from 'node:fs/promises'
import { createFileVerifier, hashDocument } from './pdf-file.ts'
import { createReadStream } from 'node:fs'
import { once } from 'node:events'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { assetPath, createPdfHandler, fileBody, parsePdfUrl } from './pdf-protocol.ts'
import { workspace, writePdf } from './storage/test-harness.ts'

const url = 'sova-pdf://doc/book-1'
async function setup() {
  const dir = await workspace()
  const { bytes, path } = await writePdf(dir, 'test.pdf', 100)
  const canonical = await realpath(path)
  const getDocumentFile = vi.fn(async (id: string) =>
    id === 'unknown'
      ? null
      : {
          id,
          contentHash: createHash('sha256').update(bytes).digest('hex'),
          filePath: id === 'book-1' ? canonical : join(dir, id + '.pdf'),
        },
  )
  return {
    bytes,
    path,
    getDocumentFile,
    handle: createPdfHandler({ getDocumentFile }, 'http://localhost:5173'),
  }
}

it('rejects path input, unknown origins and unsupported methods before querying storage', async () => {
  const { handle, getDocumentFile } = await setup()
  for (const suffix of ['', 'one/two', 'one%2ftwo', 'a..b', 'a%5Cb', 'a?path=foo', 'a%00']) {
    expect((await handle(new Request('sova-pdf://doc/' + suffix))).status).toBe(400)
  }
  expect((await handle(new Request(url, { method: 'POST' }))).status).toBe(405)
  expect(
    (await handle(new Request(url, { headers: { Origin: 'https://example.org' } }))).status,
  ).toBe(403)
  expect(getDocumentFile).not.toHaveBeenCalled()
  for (const [id, code] of [
    ['unknown', 'DOCUMENT_NOT_FOUND'],
    ['gone', 'FILE_MISSING'],
  ]) {
    const res = await handle(new Request('sova-pdf://doc/' + id))
    expect(res.status).toBe(404)
    expect(res.headers.get('X-Sova-Pdf-Error')).toBe(code)
  }
})

it('serves HEAD, full files and single ranges from the stored path', async () => {
  const { handle, bytes, getDocumentFile } = await setup()
  for (const origin of ['null', 'file://', 'http://localhost:5173']) {
    const head = await handle(new Request(url, { method: 'HEAD', headers: { origin } }))
    expect(head.status).toBe(200)
    expect(head.body).toBeNull()
    expect(head.headers.get('Content-Length')).toBe(String(bytes.length))
    expect(head.headers.get('Accept-Ranges')).toBe('bytes')
    expect(head.headers.get('Access-Control-Allow-Origin')).toBe(origin)
  }
  const full = await handle(new Request(url))
  expect(getDocumentFile).toHaveBeenCalledWith('book-1')
  expect(Buffer.from(await full.arrayBuffer())).toEqual(bytes)
  for (const [range, start, end] of [
    ['0-1023', 0, 1023],
    ['1024-', 1024, bytes.length - 1],
    ['-512', bytes.length - 512, bytes.length - 1],
  ] as const) {
    const res = await handle(new Request(url, { headers: { Range: 'bytes=' + range } }))
    expect(res.status).toBe(206)
    expect(res.headers.get('Content-Range')).toBe(`bytes ${start}-${end}/${bytes.length}`)
    expect(Buffer.from(await res.arrayBuffer())).toEqual(bytes.subarray(start, end + 1))
  }
  for (const range of [
    'bytes=-0',
    'bytes=1-0',
    'bytes=0-2,4-5',
    'other=0-',
    'bytes=' + bytes.length + '-',
  ]) {
    const res = await handle(new Request(url, { headers: { range } }))
    expect(res.status).toBe(416)
    expect(res.headers.get('Content-Range')).toBe('bytes */' + bytes.length)
  }
})

it('destroys the actual stream and releases its handle for cancel and abort', async () => {
  const { path } = await setup()
  for (const cancel of [true, false]) {
    const stream = createReadStream(path, { highWaterMark: 16 })
    const closed = once(stream, 'close')
    const controller = new AbortController()
    const reader = fileBody(stream, controller.signal).getReader()
    await reader.read()
    if (cancel) await reader.cancel()
    else controller.abort()
    expect(stream.destroyed).toBe(true)
    await closed
    expect(stream.closed).toBe(true)
  }
})

it('limits offline assets to named buckets, file types and a single path component', async () => {
  const { handle, getDocumentFile } = await setup()
  const root = 'sova-pdf://assets/'
  for (const path of [
    'bad/a.js',
    'worker/a..b.js',
    'cmaps/../x.js',
    'worker/%2e%2e%2fa.js',
    'worker/a.map',
    'worker/x/y.js',
  ])
    expect(parsePdfUrl(root + path)).toBeNull()
  expect(assetPath('root', '../escape.mjs')).toBeNull()
  const res = await handle(new Request(root + 'worker/pdf.worker.min.mjs', { method: 'HEAD' }))
  expect(res.status).toBe(200)
  expect(res.headers.get('content-type')).toContain('text/javascript')
  expect(getDocumentFile).not.toHaveBeenCalled()
})

it('checks the open handle, caches repeated ranges, and rejects replacement or invalid headers', async () => {
  const { path, bytes, getDocumentFile } = await setup()
  const hash = vi.fn(hashDocument)
  const handle = createPdfHandler({ getDocumentFile }, undefined, createFileVerifier(hash))
  for (const range of ['bytes=0-1', 'bytes=5-10', 'bytes=-2']) {
    const res = await handle(new Request(url, { headers: { range } }))
    expect(res.status).toBe(206)
    await res.arrayBuffer()
  }
  expect(hash).toHaveBeenCalledOnce()
  const changed = Buffer.from(bytes)
  changed[30] ^= 1
  await writeFile(path + '.copy', changed)
  await rename(path + '.copy', path)
  const check = async () => {
    const response = await handle(new Request(url))
    expect(response.status).toBe(409)
    expect(response.headers.get('X-Sova-Pdf-Error')).toBe('FILE_MODIFIED')
  }
  await check()
  expect(hash).toHaveBeenCalledTimes(2)
  await writeFile(path, Buffer.concat([bytes, Buffer.from('changed')]))
  await check()
  expect(hash).toHaveBeenCalledTimes(3)
  await writeFile(path, 'not a pdf')
  await check()
  expect(hash).toHaveBeenCalledTimes(3)
})

it('rejects junction or symlink paths as FILE_INVALID even when the target matches', async () => {
  const dir = await workspace()
  const real = join(dir, 'real')
  await mkdir(real)
  const { bytes, path } = await writePdf(real, 'book.pdf')
  const link = join(dir, 'link')
  await symlink(real, link, process.platform === 'win32' ? 'junction' : 'dir')
  const check = async (filePath: string) => {
    const getDocumentFile = async (id: string) => ({
      id,
      filePath,
      contentHash: createHash('sha256').update(bytes).digest('hex'),
    })
    const res = await createPdfHandler({ getDocumentFile })(new Request(url))
    expect(res.status).toBe(409)
    expect(res.headers.get('X-Sova-Pdf-Error')).toBe('FILE_INVALID')
  }
  await check(join(link, 'book.pdf'))
  const direct = join(dir, 'link.pdf')
  try {
    await symlink(path, direct, 'file')
  } catch (error) {
    if (process.platform !== 'win32' || (error as NodeJS.ErrnoException).code !== 'EPERM')
      throw error
    // Unprivileged Windows accounts can still create a real terminal reparse point.
    await symlink(real, direct, 'junction')
  }
  await check(direct)
})

it('shares one hash for concurrent checks and isolates a cancelled waiter', async () => {
  const dir = await workspace()
  const { bytes, path } = await writePdf(dir, 'shared.pdf', 3)
  const canonical = await realpath(path)
  const expected = createHash('sha256').update(bytes).digest('hex')
  let release!: () => void
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  let hashAborted = false
  const hash = vi.fn(async (handle: FileHandle, signal: AbortSignal) => {
    signal.addEventListener('abort', () => (hashAborted = true), { once: true })
    await gate
    return hashDocument(handle, signal)
  })
  const verify = createFileVerifier(hash)
  const before = await lstat(canonical)
  const handles = await Promise.all([
    open(canonical, 'r'),
    open(canonical, 'r'),
    open(canonical, 'r'),
  ])
  try {
    const controllers = [new AbortController(), new AbortController(), new AbortController()]
    const checks = handles.map((handle, index) =>
      verify(canonical, before, handle, expected, controllers[index]!.signal),
    )
    await vi.waitFor(() => expect(hash).toHaveBeenCalledTimes(1))
    controllers[0]!.abort(new Error('cancel-first'))
    await expect(checks[0]).rejects.toThrow('cancel-first')
    controllers[1]!.abort(new Error('cancel-second'))
    await expect(checks[1]).rejects.toThrow('cancel-second')
    expect(hashAborted).toBe(false)
    release()
    await expect(checks[2]).resolves.toBeUndefined()
    expect(hash).toHaveBeenCalledTimes(1)
    expect(hashAborted).toBe(false)
  } finally {
    await Promise.all(handles.map((handle) => handle.close()))
  }
})

it('aborts the shared hash after every waiter cancels and starts fresh afterwards', async () => {
  const dir = await workspace()
  const { bytes, path } = await writePdf(dir, 'cancel.pdf', 3)
  const canonical = await realpath(path)
  const expected = createHash('sha256').update(bytes).digest('hex')
  let jobSignal: AbortSignal | undefined
  const hash = vi.fn(async (handle: FileHandle, signal: AbortSignal) => {
    if (!jobSignal) {
      jobSignal = signal
      await new Promise<never>((_, reject) => {
        const abort = () => reject(signal.reason)
        if (signal.aborted) abort()
        else signal.addEventListener('abort', abort, { once: true })
      })
    }
    return hashDocument(handle, signal)
  })
  const verify = createFileVerifier(hash)
  const before = await lstat(canonical)
  const handles = await Promise.all([
    open(canonical, 'r'),
    open(canonical, 'r'),
    open(canonical, 'r'),
  ])
  try {
    const first = new AbortController()
    const second = new AbortController()
    const p1 = verify(canonical, before, handles[0]!, expected, first.signal)
    const p2 = verify(canonical, before, handles[1]!, expected, second.signal)
    await vi.waitFor(() => expect(hash).toHaveBeenCalledTimes(1))
    first.abort(new Error('one'))
    await expect(p1).rejects.toThrow('one')
    expect(jobSignal?.aborted).toBe(false)
    second.abort(new Error('two'))
    await expect(p2).rejects.toThrow('two')
    await vi.waitFor(() => expect(jobSignal?.aborted).toBe(true))
    const p3 = verify(canonical, before, handles[2]!, expected, new AbortController().signal)
    await expect(p3).resolves.toBeUndefined()
    expect(hash).toHaveBeenCalledTimes(2)
  } finally {
    await Promise.all(handles.map((handle) => handle.close()))
  }
})
