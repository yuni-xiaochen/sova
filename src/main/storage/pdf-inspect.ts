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

const OVERLAP = 1024
const PAGE_OBJECT = /\/Type\s*\/Page(?![A-Za-z0-9])/g
const PAGE_TREE = /\/Type\s*\/Pages\b[\s\S]{0,512}?\/Count\s+(\d+)/g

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

interface RefCounter {
  pageCount: number
  pageTreeCount: number
}

function countRefsInWindow(
  text: string,
  base: number,
  previousEnd: number,
  isFinal: boolean,
  counter: RefCounter,
) {
  const pageRe = new RegExp(PAGE_OBJECT.source, 'g')
  for (const match of text.matchAll(pageRe)) {
    const end = (match.index ?? 0) + match[0].length
    if (end === text.length && !isFinal) continue
    if (base + end >= previousEnd) counter.pageCount++
  }
  const treeRe = new RegExp(PAGE_TREE.source, 'g')
  for (const match of text.matchAll(treeRe)) {
    const end = (match.index ?? 0) + match[0].length
    if (end === text.length && !isFinal) continue
    if (base + end < previousEnd) continue
    const count = Number.parseInt(match[1]!, 10)
    if (Number.isSafeInteger(count) && count > counter.pageTreeCount) counter.pageTreeCount = count
  }
}

function flushTrailingRefs(tail: string, counter: RefCounter) {
  const pageRe = new RegExp(PAGE_OBJECT.source, 'g')
  for (const match of tail.matchAll(pageRe)) {
    if ((match.index ?? 0) + match[0].length === tail.length) counter.pageCount++
  }
  const treeRe = new RegExp(PAGE_TREE.source, 'g')
  for (const match of tail.matchAll(treeRe)) {
    if ((match.index ?? 0) + match[0].length !== tail.length) continue
    const count = Number.parseInt(match[1]!, 10)
    if (Number.isSafeInteger(count) && count > counter.pageTreeCount) counter.pageTreeCount = count
  }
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
  let pending = ''
  let processedTotal = 0
  const counter: RefCounter = { pageCount: 0, pageTreeCount: 0 }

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

      const previousEnd = processedTotal
      const combined = pending + chunk.toString('latin1')
      const base = previousEnd - pending.length
      processedTotal += chunk.length
      countRefsInWindow(combined, base, previousEnd, false, counter)
      pending = combined.slice(-OVERLAP)
    }
  } catch (error) {
    throw fileError(error, 'Cannot read PDF file')
  }

  if (pending) flushTrailingRefs(pending, counter)
  if (totalBytes === 0 || headLength < head.length || head.toString('latin1') !== '%PDF-') {
    throw new RequestError({ code: 'INVALID_INPUT', message: 'Not a valid PDF file' })
  }
  const estimated = counter.pageCount > 0 ? counter.pageCount : counter.pageTreeCount
  return {
    filePath,
    contentHash: hash.digest('hex'),
    pageCount: Math.max(1, estimated),
    title: defaultTitle(filePath),
  }
}
