import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { realpath } from 'node:fs/promises'
import { basename, resolve } from 'node:path'
import { RequestError } from '../ipc/result.ts'
import { documentIdentity, hasPdfExtension } from '../pdf-file.ts'
import { PdfPageScanner } from './pdf-scan.ts'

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

function defaultTitle(filePath: string) {
  const cleaned = basename(filePath).replace(/\.pdf$/i, '').trim()
  return cleaned || '未命名文档'
}

export async function inspectPdf(inputPath: string): Promise<InspectedPdf> {
  let filePath: string
  try {
    // Store the canonical target so the protocol accepts junction or symlink input paths.
    filePath = await realpath(resolve(inputPath))
  } catch (error) {
    throw fileError(error, 'Cannot inspect PDF file')
  }
  if (!hasPdfExtension(filePath)) {
    throw new RequestError({ code: 'INVALID_INPUT', message: 'Not a PDF file' })
  }
  let info
  try {
    info = await documentIdentity(filePath)
  } catch (error) {
    throw fileError(error, 'Cannot inspect PDF file')
  }
  if (!info) {
    throw new RequestError({ code: 'INVALID_INPUT', message: 'Not a valid PDF file' })
  }
  if (info.size === 0) {
    throw new RequestError({ code: 'INVALID_INPUT', message: 'Not a valid PDF file' })
  }

  const hash = createHash('sha256')
  const head = Buffer.alloc(5)
  let headLength = 0
  let totalBytes = 0
  const scanner = new PdfPageScanner()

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
      scanner.feed(chunk.toString('latin1'))
    }
  } catch (error) {
    throw fileError(error, 'Cannot read PDF file')
  }
  scanner.end()

  if (totalBytes === 0 || headLength < head.length || head.toString('latin1') !== '%PDF-') {
    throw new RequestError({ code: 'INVALID_INPUT', message: 'Not a valid PDF file' })
  }
  const estimated = scanner.pageCount > 0 ? scanner.pageCount : scanner.pageTreeCount
  return {
    filePath,
    contentHash: hash.digest('hex'),
    pageCount: Math.max(1, estimated),
    title: defaultTitle(filePath),
  }
}
