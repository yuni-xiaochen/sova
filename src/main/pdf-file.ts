import { createHash } from 'node:crypto'
import type { Stats } from 'node:fs'
import { lstat, open, realpath } from 'node:fs/promises'
import type { FileHandle } from 'node:fs/promises'
import { dirname, extname, relative } from 'node:path'

export type FileProblem = 'FILE_INVALID' | 'FILE_MODIFIED'

export function hasPdfExtension(path: string) {
  return extname(path).toLowerCase() === '.pdf'
}

// Check each component before open, including directory junctions on Windows.
// Import stores only paths that pass this check, so the protocol and import agree.
export async function documentIdentity(path: string) {
  const file = await lstat(path)
  if (!file.isFile() || file.isSymbolicLink()) return null
  for (let dir = dirname(path); dirname(dir) !== dir; dir = dirname(dir)) {
    const parent = await lstat(dir)
    if (!parent.isDirectory() || parent.isSymbolicLink()) return null
  }
  if (relative(path, await realpath(path)) !== '') return null
  return file
}

function fingerprint(path: string, info: Stats) {
  // Include identity and change time so a replacement with restored mtime misses the cache.
  return JSON.stringify([path, info.size, info.mtimeMs, info.ctimeMs, info.dev, info.ino])
}

export async function hashDocument(handle: FileHandle, signal: AbortSignal) {
  const hash = createHash('sha256')
  const buffer = Buffer.allocUnsafe(256 * 1024)
  let offset = 0
  while (true) {
    signal.throwIfAborted()
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, offset)
    if (!bytesRead) break
    hash.update(buffer.subarray(0, bytesRead))
    offset += bytesRead
  }
  return hash.digest('hex')
}

// True only when a stored path still names a canonical PDF with the recorded content.
export async function matchesDocument(path: string, expected: string) {
  try {
    if (!hasPdfExtension(path) || !(await documentIdentity(path))) return false
    const handle = await open(path, 'r')
    try {
      return (await hashDocument(handle, new AbortController().signal)) === expected
    } finally {
      await handle.close()
    }
  } catch {
    return false
  }
}

interface HashJob {
  promise: Promise<string>
  controller: AbortController
  waiters: number
}

// One hash per fingerprint. The job owns its handle, so a cancelled request
// cannot close the file under another reader; it aborts only with no waiters.
function createSharedHasher(hash: typeof hashDocument) {
  const inFlight = new Map<string, HashJob>()
  function start(path: string, key: string) {
    const controller = new AbortController()
    const job: HashJob = { controller, waiters: 0, promise: Promise.resolve('') }
    job.promise = (async () => {
      const own = await open(path, 'r')
      try {
        if (fingerprint(path, await own.stat()) !== key) throw new Error('FILE_CHANGED')
        return await hash(own, controller.signal)
      } finally {
        await own.close()
      }
    })()
    const done = () => {
      if (inFlight.get(key) === job) inFlight.delete(key)
    }
    job.promise.then(done, done)
    inFlight.set(key, job)
    return job
  }
  return (path: string, key: string, signal: AbortSignal) => {
    signal.throwIfAborted()
    const job = inFlight.get(key) ?? start(path, key)
    job.waiters++
    return new Promise<string>((resolve, reject) => {
      let settled = false
      const leave = () => {
        if (settled) return false
        settled = true
        signal.removeEventListener('abort', cancel)
        job.waiters--
        return true
      }
      function cancel() {
        if (!leave()) return
        if (!job.waiters) {
          if (inFlight.get(key) === job) inFlight.delete(key)
          job.controller.abort(signal.reason)
        }
        reject(signal.reason)
      }
      signal.addEventListener('abort', cancel, { once: true })
      job.promise.then(
        (value) => {
          if (leave()) resolve(value)
        },
        (error: unknown) => {
          if (leave()) reject(error)
        },
      )
    })
  }
}

export function createFileVerifier(hash = hashDocument) {
  const verified = new Map<string, string>()
  const shared = createSharedHasher(hash)
  return async (
    path: string,
    before: Stats,
    handle: FileHandle,
    expected: string,
    signal: AbortSignal,
  ): Promise<FileProblem | undefined> => {
    const key = fingerprint(path, before)
    if (key !== fingerprint(path, await handle.stat())) return 'FILE_MODIFIED'
    const header = Buffer.alloc(5)
    await handle.read(header, 0, 5, 0)
    if (header.toString('latin1') !== '%PDF-') return 'FILE_MODIFIED'
    let actual = verified.get(key)
    if (actual === undefined) {
      try {
        actual = await shared(path, key, signal)
      } catch (error) {
        if (error instanceof Error && error.message === 'FILE_CHANGED') return 'FILE_MODIFIED'
        throw error
      }
    }
    if (actual !== expected || key !== fingerprint(path, await handle.stat()))
      return 'FILE_MODIFIED'
    const current = await documentIdentity(path)
    if (!current) return 'FILE_INVALID'
    if (key !== fingerprint(path, current)) return 'FILE_MODIFIED'
    verified.delete(key)
    verified.set(key, actual)
    if (verified.size > 64) verified.delete(verified.keys().next().value!)
    return undefined
  }
}
