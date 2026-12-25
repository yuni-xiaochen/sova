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
  expect(screen.getByRole('main')).toHaveTextContent('本地 PDF 已就绪')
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
  expect(turn).toMatchObject({ sessionId: 'doc', role: 'tutor' })
  const { turnId } = turn as { turnId: string }
  const listener = on.mock.calls.at(-1)![1]
  act(() => {
    listener({ sessionId: 'doc', event: { type: 'delta.text', turnId: 'other', text: '忽略' } })
    listener({ sessionId: 'doc', event: { type: 'delta.text', turnId, text: '示例回答' } })
  })
  expect(screen.queryByText('忽略')).toBeNull()
  expect(screen.getByText('示例回答')).toBeVisible()
  fireEvent.click(screen.getByText('停止生成'))
  expect(invoke).toHaveBeenCalledWith('agent.cancelTurn', { sessionId: 'doc', turnId })
  cleanup()
  expect(unsubscribe).toHaveBeenCalledOnce()
})
