// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AgentStreamPushEvent, UpdateSettingsRequest } from '../../../../shared/ipc.ts'
import { WorkbenchShell } from './WorkbenchShell.tsx'
import { useShell } from './store.ts'
import { localDay } from '../workspace/entries.ts'
import { restoreSize } from './Preferences.tsx'

const invoke = vi.fn(async (channel: string, request?: UpdateSettingsRequest) => {
  if (channel === 'cards.list') return { ok: true, data: [] }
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
  delete document.documentElement.dataset.size
  vi.restoreAllMocks()
  vi.clearAllMocks()
  vi.unstubAllGlobals()
})

async function renderShell() {
  render(<WorkbenchShell />)
  fireEvent.click(screen.getByRole('button', { name: '资料阅读' }))
  await screen.findByRole('heading', { name: '代数讲义' })
}

it('starts with career planning and supports completing, locating and reopening a goal', async () => {
  let cards: Record<string, unknown>[] = []
  const api = vi.fn(async (channel: string, request?: Record<string, unknown>) => {
    if (channel === 'cards.list') return { ok: true, data: cards }
    if (channel === 'cards.create') {
      cards = [{ ...request, id: 'goal', createdAt: new Date().toISOString() }]
      return { ok: true, data: cards[0] }
    }
    if (channel === 'cards.update') {
      cards = [{ ...cards[0], ...request }]
      return { ok: true, data: cards[0] }
    }
    return invoke(channel)
  })
  vi.stubGlobal('sova', { on, invoke: api })
  render(<WorkbenchShell />)
  expect(screen.getByRole('heading', { name: '生涯总览' })).toBeVisible()
  expect(screen.queryByRole('region', { name: '智能体对话' })).toBeNull()
  fireEvent.click(screen.getByText('实习求职'))
  fireEvent.click(await screen.findByText('添加目标'))
  const title = await screen.findByLabelText('标题')
  fireEvent.change(title, { target: { value: '投递实习' } })
  fireEvent.keyDown(title, { key: 'Enter', keyCode: 229 })
  expect(cards).toHaveLength(0)
  fireEvent.click(screen.getByText('保存'))
  fireEvent.click(await screen.findByLabelText('完成 投递实习'))
  expect(await screen.findByText('全部目标已完成')).toBeVisible()
  expect(cards[0].tags).toContain('sova:area:career')
  fireEvent.click(screen.getByText(/已完成 1 \/ 1/))
  expect(screen.getByLabelText('重新开启 投递实习')).toBeVisible()
  fireEvent.click(screen.getByText('科研项目'))
  expect(screen.queryByText('全部目标已完成')).toBeNull()
  fireEvent.click(screen.getByLabelText('工作台'))
  fireEvent.click(screen.getByLabelText(localDay(new Date())))
  fireEvent.click(screen.getByLabelText('重新开启 投递实习'))
  await screen.findByLabelText('完成 投递实习')
  fireEvent.keyDown(window, { ctrlKey: true, key: 'k' })
  const search = screen.getByLabelText('搜索工作区')
  fireEvent.change(search, { target: { value: '投递' } })
  expect(await screen.findByText('投递实习')).toBeVisible()
  expect(await screen.findByText('没有匹配的资料')).toBeVisible()
  expect(screen.getByRole('main')).not.toHaveTextContent('支持向量机')
}, 15_000)

it('leaves reading notes in the knowledge library and groups experiences by month', async () => {
  vi.stubGlobal('sova', { on, invoke: async (channel: string) => {
    if (channel === 'cards.list') return { ok: true, data: [
      { id: 'j1', title: '社团活动', tags: ['sova:journal'], createdAt: '2025-09-01T12:00:00' },
      { id: 'j2', title: '夏令营', tags: ['sova:journal'], createdAt: '2026-07-02T12:00:00' },
      { id: 'n', title: '读书笔记', tags: [], createdAt: '2026-08-01T12:00:00' },
    ] }
    return invoke(channel)
  } })
  render(<WorkbenchShell />)
  await screen.findByText('夏令营')
  expect(screen.queryByText('读书笔记')).toBeNull()
  fireEvent.click(screen.getByText('查看全部'))
  expect(screen.getByText('2026 年 7 月')).toBeVisible()
  expect(screen.getByText('2025 年 9 月')).toBeVisible()
  fireEvent.click(screen.getByLabelText('知识库'))
  expect(screen.getByText('读书笔记')).toBeVisible()
  expect(screen.queryByText('社团活动')).toBeNull()
})

it('keeps the home assistant separate from a selected document and its draft', async () => {
  await renderShell()
  const composer = () => screen.getByLabelText('向智能体提问')
  fireEvent.change(composer(), { target: { value: '文档问题' } })
  fireEvent.click(screen.getByLabelText('工作台'))
  fireEvent.click(screen.getByRole('button', { name: '智能助手' }))
  expect(composer()).toHaveValue('')
  fireEvent.click(screen.getByText('怎么准备第一份实习简历？'))
  const request = invoke.mock.calls.find(([channel]) => channel === 'agent.startTurn')?.[1]
  expect(request).toBeDefined()
  expect(request).not.toHaveProperty('documentId')
  fireEvent.click(screen.getByLabelText('资料阅读'))
  expect(composer()).toHaveValue('文档问题')
  fireEvent.click(screen.getByLabelText('工作台'))
  fireEvent.click(screen.getByRole('button', { name: '智能助手' }))
  fireEvent.click(screen.getByText('停止生成'))
})

it('retains a journal template and changes after failed saves, and confirms deletion', async () => {
  let saved = false
  const create = vi.fn().mockResolvedValueOnce({ ok: false }).mockImplementation(() => {
    saved = true
    return { ok: true }
  })
  vi.stubGlobal('sova', { on, invoke: async (channel: string, request?: unknown) => {
    if (channel === 'cards.create') return create(request)
    if (channel === 'cards.delete') saved = false
    if (channel === 'cards.list') return { ok: true, data: saved ? [{
      id: 'entry', ...create.mock.calls[1][0], createdAt: new Date().toISOString(),
    }] : [] }
    return invoke(channel)
  } })
  render(<WorkbenchShell />)
  fireEvent.click(await screen.findByText('面试复盘'))
  expect((await screen.findByLabelText('内容') as HTMLTextAreaElement).value).toContain('岗位与方向')
  fireEvent.change(screen.getByLabelText('标题'), { target: { value: '一面' } })
  fireEvent.click(screen.getByRole('button', { name: '保存' }))
  await screen.findByText('保存失败，请重试。')
  expect(screen.getByLabelText('标题')).toHaveValue('一面')
  fireEvent.click(screen.getByRole('button', { name: '保存' }))
  fireEvent.click(await screen.findByText('一面'))
  fireEvent.click(await screen.findByText('删除'))
  expect(saved).toBe(true)
  fireEvent.click(screen.getByRole('button', { name: '确认删除' }))
  await waitFor(() => expect(screen.queryByText('一面')).toBeNull())
  expect(saved).toBe(false)
})

it('restores local display size and exposes the shortcut reference', async () => {
  render(<WorkbenchShell />)
  fireEvent.click(screen.getByRole('button', { name: '设置' }))
  fireEvent.click(await screen.findByRole('button', { name: '较大' }))
  expect(document.documentElement.dataset.size).toBe('large')
  delete document.documentElement.dataset.size
  restoreSize()
  expect(document.documentElement.dataset.size).toBe('large')
  fireEvent.click(screen.getByRole('button', { name: '快捷键' }))
  expect(screen.getByText('展开或折叠右栏')).toBeVisible()
})

it('guides the first launch from a collapsed library through space creation to PDF import', async () => {
  const api = vi.fn(async (channel: string, request?: UpdateSettingsRequest) => {
    if (channel === 'spaces.list' || channel === 'documents.list') return { ok: true, data: [] }
    if (channel === 'spaces.create') return { ok: true, data: { id: 'new', name: '认知科学' } }
    if (channel === 'documents.importPdf') return { ok: true, data: null }
    return invoke(channel, request)
  })
  vi.stubGlobal('sova', { on, invoke: api })
  render(<WorkbenchShell />)
  const create = await screen.findByRole('button', { name: '创建第一个空间' })
  fireEvent.click(screen.getByRole('button', { name: '折叠左栏' }))
  await screen.findByRole('button', { name: '展开左栏' })
  fireEvent.click(create)
  await screen.findByRole('button', { name: '折叠左栏' })
  const input = screen.getByLabelText('空间名称')
  fireEvent.change(input, { target: { value: '认知科学' } })
  fireEvent.keyDown(input, { key: 'Enter' })
  fireEvent.click(await screen.findByRole('button', { name: '导入第一份 PDF' }))
  await waitFor(() => expect(api).toHaveBeenCalledWith('documents.importPdf', { spaceId: 'new' }))
  expect(screen.getByRole('heading', { name: '认知科学' })).toBeVisible()
})

it('renders the three panes, course and document progress from IPC', async () => {
  await renderShell()
  expect(screen.getByRole('complementary', { name: '空间导航' })).toHaveTextContent('数学课')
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
  await screen.findByRole('heading', { name: '生涯总览' })
  fireEvent.click(screen.getByRole('button', { name: '资料阅读' }))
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
  fireEvent.click(screen.getByRole('button', { name: '设置' }))
  fireEvent.click(await screen.findByRole('button', { name: '深色' }))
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
