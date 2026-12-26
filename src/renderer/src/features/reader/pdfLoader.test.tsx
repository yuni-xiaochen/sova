// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, act } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { StudyDocument } from '../../../../shared/index.ts'
import { pdfErrors } from './pdfLoader.ts'
import PdfReader from './PdfReader.tsx'

const { getDocument, destroy } = vi.hoisted(() => ({ getDocument: vi.fn(), destroy: vi.fn() }))
vi.mock('pdfjs-dist', () => ({
  getDocument,
  PDFWorker: { create: () => ({ destroy: vi.fn() }) },
  PasswordException: class extends Error {},
  InvalidPDFException: class extends Error {},
  PDFDataRangeTransport: class {},
  TextLayer: class {
    async render() {}
    cancel() {}
  },
}))
class MockWorker extends EventTarget {
  constructor() {
    super()
    workers.push(this)
  }
  terminate = vi.fn()
  postMessage = vi.fn()
}
const workers: MockWorker[] = []
const doc = { id: 'a', pageCount: 8, lastReadPage: 1 } as StudyDocument
const fetchBytes = vi.fn()
beforeEach(() => {
  vi.stubGlobal('Worker', MockWorker)
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  )
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(530)
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(600)
  vi.stubGlobal('sova', { invoke: async () => ({ ok: true, data: [] }) })
  vi.stubGlobal(
    'URL',
    class extends URL {
      static createObjectURL() {
        return 'blob:local'
      }
      static revokeObjectURL() {}
    },
  )
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (init?.method === 'HEAD')
      return new Response(null, { headers: { 'Content-Length': '500000' } })
    if (url.endsWith('.mjs')) return new Response('worker')
    return fetchBytes()
  })
  destroy.mockResolvedValue(undefined)
  getDocument.mockImplementation(() => ({
    destroy,
    promise: Promise.resolve({
      numPages: 8,
      getPage: async () => ({
        userUnit: 1,
        cleanup: vi.fn(),
        getViewport: () => ({ width: 500, height: 800 }),
        render: () => ({ promise: Promise.resolve(), cancel: vi.fn() }),
        streamTextContent: () => ({}),
      }),
    }),
  }))
})
afterEach(() => {
  cleanup()
  workers.at(-1)?.dispatchEvent(new Event('error'))
  workers.length = 0
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.clearAllMocks()
  vi.unstubAllGlobals()
})
it.each(['404', '416', 'truncated', 'error', 'messageerror', 'exit'])(
  'retires a loaded session after %s and reopens from retry',
  async (reason) => {
    render(<PdfReader doc={doc} />)
    await screen.findByRole('textbox')
    const { range, worker } = getDocument.mock.calls[0][0]
    expect(range).toBeDefined()
    const crash = ['error', 'messageerror', 'exit'].includes(reason)
    await act(async () => {
      if (crash) workers[0].dispatchEvent(new Event(reason))
      else {
        fetchBytes.mockResolvedValueOnce(
          reason === 'truncated'
            ? new Response('short', { status: 206 })
            : new Response(null, {
                status: Number(reason),
                headers: { 'X-Sova-Pdf-Error': reason === '404' ? 'FILE_MISSING' : 'RANGE' },
              }),
        )
        await range.requestDataRange(300000, 350000)
      }
    })
    expect(await screen.findByRole('alert')).toHaveTextContent(
      crash ? '引擎' : reason === '404' ? '缺失' : '分片',
    )
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(destroy).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByText('重试'))
    await screen.findByRole('textbox')
    expect(getDocument).toHaveBeenCalledTimes(2)
    expect(getDocument.mock.calls[1][0].worker).not.toBe(worker)
    expect(workers[0].terminate).toHaveBeenCalledOnce()
  },
)

it('retires a silent worker only after consecutive missed probes', async () => {
  vi.useFakeTimers()
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
  await act(async () => {
    render(<PdfReader doc={doc} />)
  })
  expect(screen.getByRole('textbox')).toBeVisible()
  const advance = async (ms: number) => {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ms)
    })
  }
  await advance(60000)
  expect(workers[0].postMessage).toHaveBeenCalledWith('sova:ping')
  expect(workers[0].postMessage).toHaveBeenCalledTimes(1)
  expect(screen.queryByRole('alert')).toBeNull()
  await advance(30000)
  expect(screen.queryByRole('alert')).toBeNull()
  expect(workers[0].terminate).not.toHaveBeenCalled()
  await advance(30000)
  expect(screen.getByRole('alert')).toHaveTextContent('引擎')
  expect(workers[0].terminate).toHaveBeenCalledOnce()
})

it('resets missed probes after a pong before retiring a worker', async () => {
  vi.useFakeTimers()
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
  await act(async () => {
    render(<PdfReader doc={doc} />)
  })
  const advance = async (ms: number) => {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ms)
    })
  }
  await advance(90000)
  expect(screen.queryByRole('alert')).toBeNull()
  await act(async () => {
    workers[0].dispatchEvent(new MessageEvent('message', { data: 'sova:pong' }))
  })
  await advance(60000)
  expect(screen.queryByRole('alert')).toBeNull()
  await advance(60000)
  expect(screen.getByRole('alert')).toHaveTextContent('引擎')
  expect(workers[0].postMessage).toHaveBeenCalledTimes(2)
})

it('explains invalid path links and modified content with different re-import outcomes', () => {
  expect(pdfErrors.FILE_INVALID).toContain('真实本地路径')
  expect(pdfErrors.FILE_INVALID).toContain('保留')
  expect(pdfErrors.FILE_MODIFIED).toContain('新文档')
  expect(pdfErrors.FILE_INVALID).not.toBe(pdfErrors.FILE_MODIFIED)
})

it('does not turn a stale range rejection into an error in a new book', async () => {
  const view = render(<PdfReader doc={doc} />)
  await screen.findByRole('textbox')
  const { range } = getDocument.mock.calls[0][0]
  let fail!: (error: Error) => void
  fetchBytes.mockImplementationOnce(
    () =>
      new Promise((_, reject) => {
        fail = reject
      }),
  )
  const reading = range.requestDataRange(300000, 350000)
  view.rerender(<PdfReader doc={{ ...doc, id: 'b' }} />)
  await screen.findByRole('textbox')
  await act(async () => {
    fail(new Error('late'))
    await reading
  })
  expect(screen.queryByRole('alert')).toBeNull()
  expect(workers[0].terminate).not.toHaveBeenCalled()
})
