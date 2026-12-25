import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { basename, resolve } from 'node:path'
import { RequestError } from '../ipc/result.ts'

export interface InspectedPdf {
  filePath: string
  contentHash: string
  pageCount: number
  title: string
}

function hasCode(error: unknown, code: string) {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === code
}

function fileError(error: unknown, fallback: string): RequestError {
  if (error instanceof RequestError) return error
  if (hasCode(error, 'ENOENT') || hasCode(error, 'ENOTDIR')) {
    return new RequestError({ code: 'NOT_FOUND', message: 'PDF file not found' })
  }
  if (hasCode(error, 'EACCES') || hasCode(error, 'EPERM')) {
    return new RequestError({ code: 'PERMISSION_DENIED', message: 'Cannot read PDF file' })
  }
  return new RequestError({ code: 'STORAGE_ERROR', message: fallback })
}

const PAGE_OBJECT = /\/Type\s*\/Page(?![A-Za-z0-9])/g
const PAGE_TREE = /\/Type\s*\/Pages\b[\s\S]{0,512}?\/Count\s+(\d+)/g

function defaultTitle(filePath: string) {
  const cleaned = basename(filePath).replace(/\.pdf$/i, '').trim()
  return cleaned || '未命名文档'
}

export async function inspectPdf(inputPath: string): Promise<InspectedPdf> {
  const filePath = resolve(inputPath)
  let info
  try {
    info = await stat(filePath)
  } catch (error) {
    throw fileError(error, 'Cannot inspect PDF file')
  }
  if (!info.isFile()) {
    throw new RequestError({ code: 'INVALID_INPUT', message: 'Not a PDF file' })
  }
  if (info.size === 0) {
    throw new RequestError({ code: 'INVALID_INPUT', message: 'Not a valid PDF file' })
  }

  const hash = createHash('sha256')
  const head = Buffer.alloc(5)
  let headLength = 0
  let totalBytes = 0
  let pageCount = 0
  let pageTreeCount = 0
  let pending = ''

  const stream = createReadStream(filePath)
  try {
    for await (const raw of stream) {
      const chunk = Buffer.isBuffer(raw) ? raw : Buffer.from(raw)
      if (chunk.length === 0) continue
      totalBytes += chunk.length
      hash.update(chunk)

      if (headLength < head.length) {
        const take = Math.min(head.length - headLength, chunk.length)
        chunk.copy(head, headLength, 0, take)
        headLength += take
        if (headLength === head.length && head.toString('latin1') !== '%PDF-') {
          throw new RequestError({ code: 'INVALID_INPUT', message: 'Not a valid PDF file' })
        }
      }

      const text = chunk.toString('latin1')
      const combined = pending + text
      const offset = pending.length
      for (const match of combined.matchAll(PAGE_OBJECT)) {
        if ((match.index ?? 0) + match[0].length > offset) pageCount++
      }
      for (const match of combined.matchAll(PAGE_TREE)) {
        if ((match.index ?? 0) + match[0].length > offset) {
          const count = Number.parseInt(match[1], 10)
          if (Number.isSafeInteger(count) && count > pageTreeCount) pageTreeCount = count
        }
      }
      pending = combined.slice(-512)
    }
  } catch (error) {
    throw fileError(error, 'Cannot read PDF file')
  }

  if (totalBytes === 0 || headLength < head.length || head.toString('latin1') !== '%PDF-') {
    throw new RequestError({ code: 'INVALID_INPUT', message: 'Not a valid PDF file' })
  }
  const estimated = pageCount > 0 ? pageCount : pageTreeCount
  return {
    filePath,
    contentHash: hash.digest('hex'),
    pageCount: Math.max(1, estimated),
    title: defaultTitle(filePath),
  }
}
