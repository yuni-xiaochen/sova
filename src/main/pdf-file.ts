import { createHash } from 'node:crypto'
import type { Stats } from 'node:fs'
import { lstat, realpath } from 'node:fs/promises'
import type { FileHandle } from 'node:fs/promises'
import { dirname, relative } from 'node:path'

// Check each component before open, including directory junctions on Windows.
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

export function createFileVerifier(hash = hashDocument) {
  const verified = new Map<string, string>()
  return async (
    path: string,
    before: Stats,
    handle: FileHandle,
    expected: string,
    signal: AbortSignal,
  ) => {
    const key = fingerprint(path, before)
    if (key !== fingerprint(path, await handle.stat())) return false
    const header = Buffer.alloc(5)
    await handle.read(header, 0, 5, 0)
    if (header.toString('latin1') !== '%PDF-') return false
    const actual = verified.get(key) ?? (await hash(handle, signal))
    if (actual !== expected || key !== fingerprint(path, await handle.stat())) return false
    const current = await lstat(path)
    if (
      !current.isFile() ||
      key !== fingerprint(path, current) ||
      relative(path, await realpath(path)) !== ''
    )
      return false
    verified.delete(key)
    verified.set(key, actual)
    if (verified.size > 64) verified.delete(verified.keys().next().value!)
    return true
  }
}
