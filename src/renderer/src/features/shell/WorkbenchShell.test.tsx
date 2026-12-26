// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AgentStreamPushEvent, UpdateSettingsRequest } from '../../../../shared/ipc.ts'
import { WorkbenchShell } from './WorkbenchShell.tsx'
import { useShell } from './store.ts'

const invoke = vi.fn(async (channel: string, request?: UpdateSettingsRequest) => {
  if (channel === 'spaces.list')
    return {
      ok: true,
      data: [
        { id: 'space', name: '数学课' },
        { id: 'ml', name: '机器学习' },
      ],
    }
  if (channel === 'documents.list')
    return {
      ok: true,
      data: [
        {
          id: 'doc',
          spaceId: 'space',
          title: '代数讲义',
          kind: 'pdf',
          lastReadPage: 2,
          pageCount: 8,
        },
        {
          id: 'svm',
          spaceId: 'ml',
          title: '支持向量机',
          kind: 'pdf',
          lastReadPage: 5,
          pageCount: 36,
        },
      ],
    }
  return { ok: true, data: { theme: request?.theme ?? 'system' } }
})
const unsubscribe = vi.fn()
const on = vi.fn(
  (_channel: string, _listener: (payload: AgentStreamPushEvent) => void) => unsubscribe,
)
const scheme = Object.assign(new EventTarget(), { matches: false })

beforeEach(() => {
  vi.stubGlobal('sova', { invoke, on })
  vi.stubGlobal('matchMedia', () => scheme)
  // jsdom has no layout engine. Give the real panel group a nonzero measurement.
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(1000)
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1000)
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  )
})

afterEach(() => {
  cleanup()
  window.localStorage.clear()
  useShell.setState(useShell.getInitialState(), true)
  scheme.matches = false
  delete document.documentElement.dataset.theme
  vi.restoreAllMocks()
  vi.clearAllMocks()
  vi.unstubAllGlobals()
})

async function renderShell() {
  render(<WorkbenchShell />)
  await screen.findByRole('heading', { name: '代数讲义' })
}

it('renders the three panes, course and document progress from IPC', async () => {
  await renderShell()
  expect(screen.getByRole('complementary', { name: '课程资料' })).toHaveTextContent('数学课')
  expect(screen.getByRole('main')).toHaveTextContent('2 / 8 页')
  expect(screen.getByRole('region', { name: '阅读画布' })).toBeVisible()
  expect(screen.getByRole('complementary', { name: '伴读面板' })).toHaveTextContent('知识卡片')
  expect(invoke).toHaveBeenCalledWith('spaces.list')
  expect(invoke).toHaveBeenCalledWith('documents.list', {})
})

it('restores the saved space and document selection on startup', async () => {
  window.localStorage.setItem(
    'sova:last-selection',
    JSON.stringify({ spaceId: 'ml', documentId: 'svm' }),
  )
  render(<WorkbenchShell />)
  await screen.findByRole('heading', { name: '支持向量机' })
  expect(screen.getByRole('button', { name: '机器学习' })).toHaveAttribute('aria-pressed', 'true')
  expect(screen.getByRole('button', { name: /^支持向量机/ })).toHaveAttribute(
    'aria-pressed',
    'true',
  )
  expect(screen.getByRole('main')).toHaveTextContent('5 / 36 页')
})

it('collapses and restores both sides with toolbar and shortcuts', async () => {
  await renderShell()
  for (const [side, shiftKey] of [
    ['左栏', false],
    ['右栏', true],
  ] as const) {
    const button = screen.getByRole('button', { name: '折叠' + side })
    fireEvent.click(button)
    await waitFor(() => expect(button).toHaveAttribute('aria-expanded', 'false'))
    fireEvent.keyDown(window, { key: 'b', ctrlKey: true, shiftKey })
    await waitFor(() => expect(button).toHaveAttribute('aria-expanded', 'true'))
  }
})

it('persists explicit themes and follows scheme changes only in system mode', async () => {
  await renderShell()
  fireEvent.click(screen.getByRole('button', { name: '深色' }))
  await waitFor(() => expect(document.documentElement.dataset.theme).toBe('dark'))
  expect(invoke).toHaveBeenCalledWith('settings.update', { theme: 'dark' })
  act(() => {
    scheme.dispatchEvent(new Event('change'))
  })
  expect(document.documentElement.dataset.theme).toBe('dark')
  fireEvent.click(screen.getByRole('button', { name: '跟随系统' }))
  await waitFor(() => expect(document.documentElement.dataset.theme).toBe('light'))
  scheme.matches = true
  act(() => {
    scheme.dispatchEvent(new Event('change'))
  })
  expect(document.documentElement.dataset.theme).toBe('dark')
})

it('isolates the active turn, streams text and releases the subscription', async () => {
  await renderShell()
  fireEvent.click(screen.getByText('我该如何阅读这一页？'))
  const turn = invoke.mock.calls.find(([channel]) => channel === 'agent.startTurn')?.[1]
  expect(turn).toMatchObject({ role: 'tutor', documentId: 'doc' })
  const { turnId, sessionId } = turn as { turnId: string; sessionId: string }
  expect(sessionId).toMatch(
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
  )
  const listener = on.mock.calls.at(-1)![1]
  act(() => {
    listener({ sessionId, event: { type: 'delta.text', turnId: 'other', text: '忽略' } })
    listener({ sessionId, event: { type: 'delta.text', turnId, text: '示例回答' } })
  })
  expect(screen.queryByText('忽略')).toBeNull()
  expect(await screen.findByText('示例回答')).toBeVisible()
  fireEvent.click(screen.getByText('停止生成'))
  expect(invoke).toHaveBeenCalledWith('agent.cancelTurn', { sessionId, turnId })
  cleanup()
  expect(unsubscribe).toHaveBeenCalledOnce()
})

it('passes selection context to the tutor and navigates from streamed citations', async () => {
  await renderShell()
  const anchor = { documentId: 'doc', page: 3, exactQuote: '线性映射' }
  act(() =>
    useShell.getState().dispatchSelectionAction({
      action: 'derive-formula',
      anchor,
      surroundingContext: '代数中的线性映射',
      documentTitle: '代数讲义',
    }),
  )
  const request = invoke.mock.calls.find(([channel]) => channel === 'agent.startTurn')?.[1]
  expect(request).toMatchObject({
    action: 'derive-formula',
    role: 'tutor',
    selection: anchor,
    surroundingContext: '代数中的线性映射',
  })
  expect(screen.getByRole('button', { name: 'P.3' })).toBeVisible()
  const citation = { label: '另一处定义', anchor: { ...anchor, page: 6 } }
  act(() =>
    on.mock.calls.at(-1)![1]({
      sessionId: (request as { sessionId: string }).sessionId,
      event: {
        type: 'citation.added',
        turnId: (request as { turnId: string }).turnId,
        citation,
      },
    }),
  )
  fireEvent.click(screen.getByRole('button', { name: 'P.6' }))
  expect(useShell.getState().pendingJump?.target).toEqual(citation)
  expect(useShell.getState().pendingSelectionAction).toBeUndefined()
})

it('keeps a bounded window of card previews for large collections', async () => {
  const cards = Array.from({ length: 200 }, (_, id) => ({
    id: String(id),
    title: '知识点' + id,
    body: '解释',
  }))
  const original = invoke.getMockImplementation()!
  vi.stubGlobal('sova', {
    on,
    invoke: async (channel: string, request?: UpdateSettingsRequest) =>
      channel === 'cards.list' ? { ok: true, data: cards } : original(channel, request),
  })
  await renderShell()
  fireEvent.click(screen.getByRole('tab', { name: '知识卡片' }))
  expect(await screen.findByText('知识点0')).toBeVisible()
  expect(screen.queryByText('知识点100')).toBeNull()
  const pane = screen.getByText('知识点0').closest('.inspector-content')!
  fireEvent.scroll(pane, { target: { scrollTop: 16000 } })
  expect(screen.getByText('知识点100')).toBeVisible()
  expect(screen.queryByText('知识点0')).toBeNull()
})

it('isolates failed card actions, locks retries, and preserves second-occurrence geometry', async () => {
  const anchor = {
    documentId: 'doc',
    page: 2,
    exactQuote: 'abc',
    prefix: 'abc - ',
    suffix: '!',
    startOffset: 6,
    endOffset: 9,
    rects: [{ x: 0.61, y: 0.2, width: 0.1, height: 0.05 }],
  }
  const source = { ...anchor, quote: 'abc', documentTitle: '代数讲义' }
  let complete!: () => void
  let saved = false
  const create = vi
    .fn()
    .mockResolvedValueOnce({ ok: false })
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          complete = () => {
            saved = true
            resolve({ ok: true })
          }
        }),
    )
  vi.stubGlobal('sova', {
    on,
    invoke: async (channel: string, request?: UpdateSettingsRequest) => {
      if (channel === 'cards.create') return create(request)
      if (channel === 'cards.list')
        return { ok: true, data: saved ? [{ id: 'c', title: 'abc', body: 'abc', source }] : [] }
      return invoke(channel, request)
    },
  })
  await renderShell()
  act(() =>
    useShell
      .getState()
      .dispatchSelectionAction({
        action: 'save-card',
        anchor,
        surroundingContext: 'abc - abc!',
        documentTitle: '代数讲义',
      }),
  )
  expect(await screen.findByText(/保存卡片失败.*abc/)).toBeVisible()
  expect(create).toHaveBeenCalledWith(
    expect.objectContaining({ source: expect.objectContaining(source) }),
  )
  act(() => useShell.setState({ documentId: 'svm', spaceId: 'ml' }))
  expect(screen.queryByText(/保存卡片失败/)).toBeNull()
  act(() => useShell.setState({ documentId: 'doc', spaceId: 'space' }))
  const retry = screen.getByRole('button', { name: '重试' })
  fireEvent.click(retry)
  fireEvent.click(retry)
  expect(create).toHaveBeenCalledTimes(2)
  expect(create.mock.calls[1]).toEqual(create.mock.calls[0])
  await act(async () => complete())
  expect(screen.queryByText(/保存卡片失败/)).toBeNull()
  fireEvent.click(await screen.findByRole('button', { name: 'P.2' }))
  expect(useShell.getState().pendingJump).toMatchObject({ target: { anchor }, rects: anchor.rects })
})
