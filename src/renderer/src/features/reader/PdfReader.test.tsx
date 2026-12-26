// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { StrictMode } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { StudyDocument } from '../../../../shared/index.ts'
import { selectedDocument, useShell } from '../shell/store.ts'
import PdfReader from './PdfReader.tsx'

const { open, cancel } = vi.hoisted(() => ({ open: vi.fn(), cancel: vi.fn() }))
vi.mock('./pdfLoader.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./pdfLoader.ts')>()),
  openPdfDocument: open,
  loadPdfJs: async () => ({
    TextLayer: class {
      async render() {}
      cancel() {}
    },
  }),
}))

const doc = {
  id: 'a',
  title: '代数',
  spaceId: '1',
  pageCount: 12,
  lastReadPage: 1,
} as StudyDocument
const other = { ...doc, id: 'b', spaceId: '2', title: '论文' }
const pdf = {
  numPages: 12,
  getPage: async () => ({
    userUnit: 1,
    getViewport: ({ scale }: { scale: number }) => ({ width: 500 * scale, height: 800 * scale }),
    render: () => ({ promise: Promise.resolve(), cancel }),
    streamTextContent: () => ({}),
  }),
}
const invoke = vi.fn(
  async (channel: string, request: { documentId?: string; lastReadPage?: number }) => {
    if (channel === 'documents.updateProgress')
      return { ok: true, data: { ...doc, ...request, id: request.documentId } }
    if (channel === 'documents.list') return { ok: true, data: [other] }
    return { ok: true, data: [] }
  },
)
function Connected() {
  const selected = useShell(selectedDocument)
  return <PdfReader doc={selected} />
}
const input = () => screen.getByRole('textbox', { name: '页码' })
const next = () => fireEvent.click(screen.getByRole('button', { name: '下一页' }))
beforeEach(() => {
  vi.stubGlobal('sova', { invoke })
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  )
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(532)
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(600)
  open.mockResolvedValue(pdf)
  useShell.setState({ documents: [doc], documentId: 'a', spaceId: '1' })
})
afterEach(() => {
  cleanup()
  useShell.setState(useShell.getInitialState(), true)
  window.localStorage.clear()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.clearAllMocks()
  vi.unstubAllGlobals()
})

it('survives StrictMode replay, corrects the count and clamps the restored page', async () => {
  const initial = { ...doc, pageCount: 14, lastReadPage: 13 }
  render(
    <StrictMode>
      <PdfReader doc={initial} />
    </StrictMode>,
  )
  await waitFor(() => expect(input()).toHaveValue('12'))
  expect(open.mock.calls[0][1].aborted).toBe(true)
  expect(invoke).toHaveBeenCalledWith('documents.updateProgress', {
    documentId: 'a',
    pageCount: 12,
    lastReadPage: 12,
  })
  expect(useShell.getState().documents[0].lastReadPage).toBe(12)
  expect(document.querySelectorAll('canvas').length).toBeLessThan(5)
})

it('restores after measurement even when the initial paper is shorter than the viewport', async () => {
  const setter = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop')!.set!
  vi.spyOn(Element.prototype, 'scrollTop', 'set').mockImplementation(function (
    this: HTMLElement,
    value: number,
  ) {
    const height = parseFloat((this.firstElementChild as HTMLElement).style.height)
    setter.call(this, Math.max(0, Math.min(value, height - this.clientHeight)))
  })
  render(<PdfReader doc={{ ...doc, lastReadPage: 2 }} />)
  await waitFor(() => expect(input()).toHaveValue('2'))
  expect(document.querySelector('.pdf-scroll')!.scrollTop).toBe(816)
})

it('ignores an old load when switching and releases canvas buffers', async () => {
  let complete!: (value: typeof pdf) => void
  open.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        complete = resolve
      }),
  )
  const view = render(<PdfReader doc={doc} />)
  expect(screen.getByLabelText('正在加载 PDF')).toBeVisible()
  view.rerender(<PdfReader doc={{ ...other, lastReadPage: 3 }} />)
  await waitFor(() => expect(input()).toHaveValue('3'))
  await act(async () => complete(pdf))
  expect(input()).toHaveValue('3')
  expect(open.mock.calls[0][1].aborted).toBe(true)
  const canvas = document.querySelector('canvas')!
  expect(canvas.width).toBe(500)
  view.unmount()
  expect(cancel).toHaveBeenCalled()
  expect(canvas.width + canvas.height).toBe(0)
})

it('debounces page updates, guards IME and flushes the original id on switch', async () => {
  const view = render(<PdfReader doc={doc} />)
  await screen.findByRole('textbox')
  vi.useFakeTimers()
  fireEvent.change(input(), { target: { value: '7' } })
  fireEvent.keyDown(input(), { key: 'Enter', keyCode: 229 })
  fireEvent.blur(input())
  expect(input()).toHaveValue('1')
  next()
  next()
  await act(async () => vi.advanceTimersByTimeAsync(349))
  expect(invoke).not.toHaveBeenCalledWith('documents.updateProgress', expect.anything())
  await act(async () => vi.advanceTimersByTimeAsync(1))
  expect(invoke).toHaveBeenCalledWith('documents.updateProgress', {
    documentId: 'a',
    lastReadPage: 3,
  })
  next()
  await act(async () => view.rerender(<PdfReader doc={other} />))
  expect(invoke).toHaveBeenCalledWith('documents.updateProgress', {
    documentId: 'a',
    lastReadPage: 4,
  })
  expect(input()).toHaveValue('1')
})

it('waits for the target document, consumes each jump and flashes the right page', async () => {
  render(<Connected />)
  await screen.findByRole('textbox')
  for (const [documentId, page] of [
    ['a', 7],
    ['b', 4],
  ] as const) {
    await act(async () =>
      useShell
        .getState()
        .jumpToAnchor({ label: '原文', anchor: { documentId, page, exactQuote: '片段' } }),
    )
    await waitFor(() =>
      expect(document.querySelector(`[data-page="${page}"] .flash-focus`)).toBeTruthy(),
    )
    expect(input()).toHaveValue(String(page))
    expect(useShell.getState().pendingJump).toBeUndefined()
  }
  expect(invoke).toHaveBeenCalledWith('documents.list', { spaceId: '2' })
  expect(useShell.getState().spaceId).toBe('2')
})

it.each([
  ['PASSWORD', '加密'],
  ['INVALID', '损坏'],
  ['FILE_MISSING', '缺失'],
  ['DOCUMENT_NOT_FOUND', '找不到'],
])('shows empty and retry states for %s', async (code, message) => {
  open.mockRejectedValueOnce(new Error(code))
  const view = render(<PdfReader />)
  expect(screen.getByText('请选择文档')).toBeVisible()
  view.rerender(<PdfReader doc={doc} />)
  expect(await screen.findByRole('alert')).toHaveTextContent(message)
  fireEvent.click(screen.getByText('重试'))
  expect(await screen.findByRole('textbox')).toHaveValue('1')
})
