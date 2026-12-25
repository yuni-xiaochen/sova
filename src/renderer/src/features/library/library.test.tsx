// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { StrictMode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CourseSpace, StudyDocument } from '../../../../shared/index.ts'
import { deleteDocument, loadLibrary } from './actions.ts'
import { SidebarLibrary } from './SidebarLibrary.tsx'
import { useShell } from '../shell/store.ts'

const SELECTION_KEY = 'sova:last-selection'

function space(id: string, name: string, category: CourseSpace['category'] = 'course'): CourseSpace {
  const stamp = '2026-01-01T00:00:00.000Z'
  return { id, name, category, createdAt: stamp, updatedAt: stamp }
}

function document(id: string, spaceId: string, title: string, page = 1, pageCount = 10): StudyDocument {
  const stamp = '2026-01-01T00:00:00.000Z'
  return {
    id,
    spaceId,
    title,
    kind: 'pdf',
    filePath: `C:\\docs\\${title}.pdf`,
    contentHash: `hash-${id}`,
    pageCount,
    lastReadPage: page,
    tags: [],
    createdAt: stamp,
    updatedAt: stamp,
  }
}

type Route = (request: any) => any

function setupIpc(
  initial: { spaces?: CourseSpace[]; documents?: StudyDocument[]; routes?: Record<string, Route> } = {},
) {
  const spaces = [...(initial.spaces ?? [])]
  const documents = [...(initial.documents ?? [])]
  const calls: { channel: string; request: any }[] = []
  let sequence = 0
  const routes: Record<string, Route> = {
    'spaces.list': () => ({ ok: true, data: spaces.map((item) => ({ ...item })) }),
    'spaces.create': (request) => {
      const stamp = '2026-01-02T00:00:00.000Z'
      const created: CourseSpace = {
        id: `space-new-${++sequence}`,
        name: request.name,
        category: request.category,
        createdAt: stamp,
        updatedAt: stamp,
        ...(request.semester ? { semester: request.semester } : {}),
      }
      spaces.push(created)
      return { ok: true, data: { ...created } }
    },
    'spaces.delete': (request) => {
      if (documents.some((item) => item.spaceId === request.spaceId) && request.cascadeDocuments !== true) {
        return { ok: false, error: { code: 'CONFLICT', message: 'Space contains documents' } }
      }
      for (let i = documents.length - 1; i >= 0; i--) {
        if (documents[i]!.spaceId === request.spaceId) documents.splice(i, 1)
      }
      const index = spaces.findIndex((item) => item.id === request.spaceId)
      if (index >= 0) spaces.splice(index, 1)
      return { ok: true, data: { deletedId: request.spaceId } }
    },
    'documents.list': (request) => ({
      ok: true,
      data: documents
        .filter((item) => !request?.spaceId || item.spaceId === request.spaceId)
        .map((item) => ({ ...item })),
    }),
    'documents.importPdf': (request) => {
      const imported = document(
        `doc-new-${++sequence}`,
        request.spaceId,
        `导入文档 ${sequence}`,
        1,
        12,
      )
      documents.push(imported)
      return { ok: true, data: { document: { ...imported }, duplicated: false } }
    },
    'documents.delete': (request) => {
      const index = documents.findIndex((item) => item.id === request.documentId)
      if (index >= 0) documents.splice(index, 1)
      return { ok: true, data: { deletedId: request.documentId } }
    },
    ...(initial.routes ?? {}),
  }
  const invoke = vi.fn(async (channel: string, request?: any) => {
    calls.push({ channel, request })
    const route = routes[channel]
    if (!route) return { ok: true, data: null }
    return route(request)
  })
  const on = vi.fn(() => () => {})
  vi.stubGlobal('sova', { invoke, on })
  return { invoke, calls, routes, spaces, documents }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

async function renderLoaded() {
  const view = render(<SidebarLibrary />)
  await act(async () => {
    await loadLibrary()
  })
  return view
}

beforeEach(() => {
  window.localStorage.clear()
})

afterEach(() => {
  cleanup()
  useShell.setState(useShell.getInitialState(), true)
  window.localStorage.clear()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('library states', () => {
  it('renders loading skeletons and the load error retry state', async () => {
    const gate = deferred<any>()
    setupIpc({ routes: { 'spaces.list': () => gate.promise } })
    render(<SidebarLibrary />)
    let pending!: Promise<void>
    act(() => {
      pending = loadLibrary()
    })
    expect(screen.getByRole('status', { name: '正在加载资料' })).toBeVisible()
    await act(async () => {
      gate.resolve({ ok: true, data: [] })
      await pending
    })
    expect(screen.queryByRole('status', { name: '正在加载资料' })).toBeNull()

    cleanup()
    useShell.setState(useShell.getInitialState(), true)
    const ipc = setupIpc({
      routes: {
        'spaces.list': () => ({ ok: false, error: { code: 'STORAGE_ERROR', message: 'failed' } }),
      },
    })
    await renderLoaded()
    expect(screen.getByRole('alert')).toHaveTextContent('资料加载失败')
    const retry = screen.getByRole('button', { name: '重试' })
    ipc.routes['spaces.list'] = () => ({ ok: true, data: [space('s1', '线性代数')] })
    await act(async () => {
      fireEvent.click(retry)
    })
    expect(await screen.findByRole('button', { name: '线性代数' })).toBeVisible()
  })

  it('shows guided empty states for spaces and documents', async () => {
    const ipc = setupIpc()
    await renderLoaded()
    expect(screen.getByText('还没有课程或科研空间')).toBeVisible()
    expect(screen.getByRole('button', { name: '创建第一个空间' })).toBeVisible()
    expect(screen.getByRole('button', { name: '新建空间' })).toBeVisible()

    cleanup()
    useShell.setState(useShell.getInitialState(), true)
    ipc.spaces.push(space('s1', '线性代数'))
    await renderLoaded()
    expect(screen.getByText('这个空间还没有 PDF 文档')).toBeVisible()
    expect(screen.getByRole('button', { name: '导入第一份 PDF' })).toBeVisible()
    expect(screen.getByRole('heading', { name: /课程文档/ })).toHaveTextContent('0')
  })
})

describe('space creation', () => {
  it('supports inline creation with IME-safe Enter, Escape cancel and category selection', async () => {
    const ipc = setupIpc()
    await renderLoaded()
    fireEvent.click(screen.getByRole('button', { name: '新建空间' }))
    const form = screen.getByRole('group', { name: '新建空间' })
    const nameInput = within(form).getByLabelText('空间名称')
    fireEvent.change(nameInput, { target: { value: '概率论' } })
    fireEvent.change(within(form).getByLabelText('空间分类'), { target: { value: 'research' } })
    fireEvent.change(within(form).getByLabelText('学期（可选）'), { target: { value: '2026 秋' } })

    fireEvent.keyDown(nameInput, { key: 'Enter', keyCode: 229 })
    fireEvent.keyDown(nameInput, { key: 'Enter', isComposing: true })
    expect(ipc.invoke).not.toHaveBeenCalledWith('spaces.create', expect.anything())

    fireEvent.keyDown(nameInput, { key: 'Enter' })
    await waitFor(() =>
      expect(ipc.invoke).toHaveBeenCalledWith('spaces.create', {
        name: '概率论',
        category: 'research',
        semester: '2026 秋',
      }),
    )
    expect(await screen.findByRole('button', { name: '概率论' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    expect(screen.queryByRole('group', { name: '新建空间' })).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: '新建空间' }))
    const second = screen.getByRole('group', { name: '新建空间' })
    const secondName = within(second).getByLabelText('空间名称')
    fireEvent.change(secondName, { target: { value: '取消掉' } })
    fireEvent.keyDown(secondName, { key: 'Escape' })
    expect(screen.queryByRole('group', { name: '新建空间' })).toBeNull()
    expect(ipc.invoke).not.toHaveBeenCalledWith(
      'spaces.create',
      expect.objectContaining({ name: '取消掉' }),
    )
  })

  it('keeps the form open and shows a dismissible banner when creation fails', async () => {
    const ipc = setupIpc({
      routes: {
        'spaces.create': () => ({
          ok: false,
          error: { code: 'STORAGE_ERROR', message: 'failed' },
        }),
      },
    })
    await renderLoaded()
    fireEvent.click(screen.getByRole('button', { name: '新建空间' }))
    const form = screen.getByRole('group', { name: '新建空间' })
    fireEvent.change(within(form).getByLabelText('空间名称'), { target: { value: '失败空间' } })
    fireEvent.click(within(form).getByRole('button', { name: /创建/ }))
    expect(await screen.findByRole('alert')).toHaveTextContent('创建空间失败')
    expect(screen.getByRole('group', { name: '新建空间' })).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: '关闭错误提示' }))
    expect(screen.queryByRole('alert')).toBeNull()
    expect(ipc.invoke).toHaveBeenCalledWith('spaces.create', {
      name: '失败空间',
      category: 'course',
    })
  })
})

describe('PDF import', () => {
  it('shows an importing state, imports, selects the document and saves selection', async () => {
    const gate = deferred<any>()
    const imported = document('d1', 's1', '线性代数讲义', 1, 12)
    const ipc = setupIpc({
      spaces: [space('s1', '线性代数')],
      routes: { 'documents.importPdf': () => gate.promise },
    })
    await renderLoaded()
    const button = screen.getByRole('button', { name: '导入 PDF' })
    fireEvent.click(button)
    expect(ipc.invoke).toHaveBeenCalledWith('documents.importPdf', { spaceId: 's1' })
    expect(button).toBeDisabled()
    expect(button).toHaveAttribute('aria-busy', 'true')
    expect(button).toHaveTextContent('导入中')
    await act(async () => {
      gate.resolve({ ok: true, data: { document: imported, duplicated: false } })
    })
    expect(await screen.findByRole('button', { name: /^线性代数讲义/ })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    expect(screen.getByText('p. 1/12')).toBeVisible()
    expect(screen.getByRole('button', { name: '导入 PDF' })).not.toBeDisabled()
    expect(JSON.parse(window.localStorage.getItem(SELECTION_KEY)!)).toEqual({
      spaceId: 's1',
      documentId: 'd1',
    })
  })

  it('silently ignores cancellation and keeps the current selection', async () => {
    setupIpc({
      spaces: [space('s1', '线性代数')],
      routes: { 'documents.importPdf': () => ({ ok: true, data: null }) },
    })
    await renderLoaded()
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '导入 PDF' }))
    })
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.queryByText(/导入中/)).toBeNull()
    expect(screen.getByRole('button', { name: '导入 PDF' })).not.toBeDisabled()
    expect(screen.getByText('这个空间还没有 PDF 文档')).toBeVisible()
  })

  it('locates an existing document across spaces and announces duplication', async () => {
    const existing = document('d-existing', 's2', '机器学习讲义', 3, 20)
    setupIpc({
      spaces: [space('s1', '线性代数'), space('s2', '机器学习')],
      documents: [existing],
      routes: {
        'documents.importPdf': () => ({
          ok: true,
          data: { document: existing, duplicated: true },
        }),
      },
    })
    await renderLoaded()
    expect(screen.getByRole('button', { name: '线性代数' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '导入 PDF' }))
    })
    const status = await screen.findByRole('status')
    expect(status).toHaveTextContent('机器学习')
    expect(screen.getByRole('button', { name: '机器学习' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    expect(screen.getByRole('button', { name: /^机器学习讲义/ })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    expect(JSON.parse(window.localStorage.getItem(SELECTION_KEY)!)).toEqual({
      spaceId: 's2',
      documentId: 'd-existing',
    })
    fireEvent.click(screen.getByRole('button', { name: '关闭提示' }))
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('maps import failures to a dismissible alert', async () => {
    setupIpc({
      spaces: [space('s1', '线性代数')],
      routes: {
        'documents.importPdf': () => ({
          ok: false,
          error: { code: 'NOT_FOUND', message: 'PDF file not found' },
        }),
      },
    })
    await renderLoaded()
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '导入 PDF' }))
    })
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('找不到所选 PDF 文件')
    fireEvent.click(screen.getByRole('button', { name: '关闭错误提示' }))
    expect(screen.queryByRole('alert')).toBeNull()
  })
})

describe('deletions and selection persistence', () => {
  it('confirms cascade deletion only for spaces that contain documents', async () => {
    const ipc = setupIpc({
      spaces: [space('s1', '含文档'), space('s2', '空空间')],
      documents: [document('d1', 's1', '讲义')],
    })
    await renderLoaded()
    fireEvent.click(screen.getByRole('button', { name: '删除空间 含文档' }))
    const confirm = screen.getByRole('group', { name: '确认删除空间' })
    expect(confirm).toHaveTextContent('1 份文档')
    expect(ipc.invoke).not.toHaveBeenCalledWith('spaces.delete', expect.anything())
    await act(async () => {
      fireEvent.click(within(confirm).getByRole('button', { name: '确认删除' }))
    })
    await waitFor(() =>
      expect(ipc.invoke).toHaveBeenCalledWith('spaces.delete', {
        spaceId: 's1',
        cascadeDocuments: true,
      }),
    )
    expect(await screen.findByRole('button', { name: '空空间' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    expect(screen.queryByRole('button', { name: /讲义/ })).toBeNull()

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '删除空间 空空间' }))
    })
    await waitFor(() =>
      expect(ipc.invoke).toHaveBeenCalledWith('spaces.delete', { spaceId: 's2' }),
    )
    expect(await screen.findByText('还没有课程或科研空间')).toBeVisible()
  })

  it('confirms document deletion inline, supports cancel and advances selection', async () => {
    const ipc = setupIpc({
      spaces: [space('s1', '线性代数')],
      documents: [document('d1', 's1', '第一讲'), document('d2', 's1', '第二讲', 4, 10)],
    })
    await renderLoaded()
    expect(screen.getByRole('button', { name: /^第一讲/ })).toHaveAttribute('aria-pressed', 'true')
    fireEvent.click(screen.getByRole('button', { name: '删除文档 第一讲' }))
    const confirm = screen.getByRole('group', { name: '确认删除文档' })
    fireEvent.click(within(confirm).getByRole('button', { name: '取消' }))
    expect(screen.queryByRole('group', { name: '确认删除文档' })).toBeNull()
    expect(ipc.invoke).not.toHaveBeenCalledWith('documents.delete', expect.anything())

    fireEvent.click(screen.getByRole('button', { name: '删除文档 第一讲' }))
    await act(async () => {
      fireEvent.click(
        within(screen.getByRole('group', { name: '确认删除文档' })).getByRole('button', {
          name: '确认删除',
        }),
      )
    })
    await waitFor(() =>
      expect(ipc.invoke).toHaveBeenCalledWith('documents.delete', { documentId: 'd1' }),
    )
    expect(await screen.findByRole('button', { name: /^第二讲/ })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    expect(screen.getByText('p. 4/10')).toBeVisible()
    expect(JSON.parse(window.localStorage.getItem(SELECTION_KEY)!)).toEqual({
      spaceId: 's1',
      documentId: 'd2',
    })
  })

  it('restores a still-valid saved selection after restart and falls back when stale', async () => {
    window.localStorage.setItem(
      SELECTION_KEY,
      JSON.stringify({ spaceId: 's2', documentId: 'd2' }),
    )
    const ipc = setupIpc({
      spaces: [space('s1', '线性代数'), space('s2', '机器学习')],
      documents: [document('d1', 's1', '第一讲'), document('d2', 's2', '第二讲')],
    })
    await renderLoaded()
    expect(screen.getByRole('button', { name: '机器学习' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: /^第二讲/ })).toHaveAttribute('aria-pressed', 'true')

    fireEvent.click(screen.getByRole('button', { name: '线性代数' }))
    fireEvent.click(screen.getByRole('button', { name: /^第一讲/ }))
    expect(JSON.parse(window.localStorage.getItem(SELECTION_KEY)!)).toEqual({
      spaceId: 's1',
      documentId: 'd1',
    })

    cleanup()
    useShell.setState(useShell.getInitialState(), true)
    window.localStorage.setItem(
      SELECTION_KEY,
      JSON.stringify({ spaceId: 'missing', documentId: 'missing' }),
    )
    ipc.spaces.splice(0, ipc.spaces.length, space('s1', '线性代数'), space('s2', '机器学习'))
    ipc.documents.splice(0, ipc.documents.length, document('d2', 's2', '第二讲'))
    await renderLoaded()
    expect(screen.getByRole('button', { name: '线性代数' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    expect(screen.queryByRole('button', { name: /^第二讲/ })).toBeNull()
    expect(JSON.parse(window.localStorage.getItem(SELECTION_KEY)!)).toEqual({
      spaceId: 's1',
    })
  })
})

describe('review regressions', () => {
  it('keeps the selection made while importing and offers a locate action', async () => {
    const gate = deferred<any>()
    const imported = document('d-imported', 's1', '导入的论文', 1, 9)
    const ipc = setupIpc({
      spaces: [space('s1', '原空间'), space('s2', '新空间')],
      documents: [document('d2', 's2', '已有讲义')],
      routes: { 'documents.importPdf': () => gate.promise },
    })
    await renderLoaded()
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '导入 PDF' }))
    })
    fireEvent.click(screen.getByRole('button', { name: '新空间' }))
    expect(screen.getByRole('button', { name: '新空间' })).toHaveAttribute('aria-pressed', 'true')
    await act(async () => {
      gate.resolve({ ok: true, data: { document: imported, duplicated: false } })
    })
    expect(screen.getByRole('button', { name: '新空间' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: /^已有讲义/ })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    const status = await screen.findByRole('status')
    expect(status).toHaveTextContent('已导入「导入的论文」')
    expect(status).not.toHaveTextContent('已为你定位')
    expect(JSON.parse(window.localStorage.getItem(SELECTION_KEY)!)).toEqual({
      spaceId: 's2',
      documentId: 'd2',
    })
    fireEvent.click(within(status).getByRole('button', { name: '查看' }))
    expect(screen.getByRole('button', { name: '原空间' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: /^导入的论文/ })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    expect(JSON.parse(window.localStorage.getItem(SELECTION_KEY)!)).toEqual({
      spaceId: 's1',
      documentId: 'd-imported',
    })
    expect(ipc.invoke).toHaveBeenCalledWith('documents.importPdf', { spaceId: 's1' })
  })

  it('locks the create form and top toggle while submitting', async () => {
    const gate = deferred<any>()
    setupIpc({ routes: { 'spaces.create': () => gate.promise } })
    await renderLoaded()
    fireEvent.click(screen.getByRole('button', { name: '新建空间' }))
    const form = screen.getByRole('group', { name: '新建空间' })
    const nameInput = within(form).getByLabelText('空间名称')
    fireEvent.change(nameInput, { target: { value: '提交中' } })
    await act(async () => {
      fireEvent.click(within(form).getByRole('button', { name: /创建/ }))
    })
    expect(nameInput).toBeDisabled()
    expect(screen.getByRole('button', { name: '新建空间' })).toBeDisabled()
    fireEvent.keyDown(nameInput, { key: 'Escape' })
    expect(screen.getByRole('group', { name: '新建空间' })).toBeVisible()
    await act(async () => {
      gate.resolve({
        ok: true,
        data: {
          id: 's-new',
          name: '提交中',
          category: 'course',
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-01T00:00:00.000Z',
        },
      })
    })
    await waitFor(() => expect(screen.queryByRole('group', { name: '新建空间' })).toBeNull())
    expect(await screen.findByRole('button', { name: '提交中' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
  })

  it('virtualizes long document lists with a bounded number of rendered rows', async () => {
    const docs = Array.from({ length: 300 }, (_, index) =>
      document(`d${index + 1}`, 's1', `文档 ${String(index + 1).padStart(3, '0')}`, 1, 20),
    )
    setupIpc({ spaces: [space('s1', '大课程')], documents: docs })
    const { container } = await renderLoaded()
    expect(screen.getByRole('heading', { name: /课程文档/ })).toHaveTextContent('300')
    const rows = container.querySelectorAll('button.row.document')
    expect(rows.length).toBeGreaterThan(0)
    expect(rows.length).toBeLessThan(50)
    expect(container.querySelectorAll('.virtual-row').length).toBeLessThan(50)
    expect(screen.getByRole('button', { name: /^文档 001/ })).toBeVisible()
    expect(screen.queryByRole('button', { name: /^文档 300/ })).toBeNull()
    const firstRow = screen.getByRole('button', { name: /^文档 001/ })
    fireEvent.click(screen.getByRole('button', { name: '删除文档 文档 001' }))
    const confirm = screen.getByRole('group', { name: '确认删除文档' })
    const nextRow = screen.getByRole('button', { name: /^文档 002/ })
    expect(firstRow.closest('.virtual-row')).toBe(confirm.closest('.virtual-row'))
    expect(
      firstRow.compareDocumentPosition(confirm) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
    expect(
      confirm.compareDocumentPosition(nextRow) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
    expect(container.querySelector('.virtual-confirm')).toBeNull()
    fireEvent.click(within(confirm).getByRole('button', { name: '取消' }))
    expect(screen.queryByRole('group', { name: '确认删除文档' })).toBeNull()
  })

  it('does not overwrite a mutation that lands while loadLibrary is in flight', async () => {
    const ipc = setupIpc({
      spaces: [space('s1', '课程一'), space('s2', '课程二')],
      documents: [
        document('d1', 's1', '旧文档一'),
        document('d2', 's1', '旧文档二'),
        document('d3', 's2', '另一文档'),
      ],
    })
    await renderLoaded()
    expect(useShell.getState().documentId).toBe('d1')
    const spacesGate = deferred<any>()
    const docsGate = deferred<any>()
    ipc.routes['spaces.list'] = () => spacesGate.promise
    ipc.routes['documents.list'] = () => docsGate.promise
    useShell.setState({ importing: true })
    let pendingLoad!: Promise<void>
    act(() => {
      pendingLoad = loadLibrary()
    })
    expect(useShell.getState().importing).toBe(true)
    expect(useShell.getState().status).toBe('loading')
    await act(async () => {
      await deleteDocument('d1')
    })
    expect(useShell.getState().documents.map((doc) => doc.id)).toEqual(['d2', 'd3'])
    await act(async () => {
      spacesGate.resolve({
        ok: true,
        data: [space('s1', '课程一'), space('s2', '课程二')],
      })
      docsGate.resolve({
        ok: true,
        data: [
          document('d1', 's1', '旧文档一'),
          document('d2', 's1', '旧文档二'),
          document('d3', 's2', '另一文档'),
        ],
      })
      await pendingLoad
    })
    const state = useShell.getState()
    expect(state.status).toBe('ready')
    expect(state.documents.map((doc) => doc.id)).toEqual(['d2', 'd3'])
    expect(state.documentId).toBe('d2')
    expect(state.importing).toBe(true)
  })

  it('unlocks the create form after StrictMode failures and succeeds on retry', async () => {
    const ipc = setupIpc()
    await act(async () => {
      await loadLibrary()
    })
    let attempts = 0
    ipc.routes['spaces.create'] = (request: any) => {
      attempts++
      if (attempts === 1) {
        return { ok: false, error: { code: 'STORAGE_ERROR', message: 'failed' } }
      }
      return {
        ok: true,
        data: {
          id: 's-strict',
          name: request.name,
          category: request.category,
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-01T00:00:00.000Z',
        },
      }
    }
    render(
      <StrictMode>
        <SidebarLibrary />
      </StrictMode>,
    )
    fireEvent.click(screen.getByRole('button', { name: '新建空间' }))
    const form = screen.getByRole('group', { name: '新建空间' })
    fireEvent.change(within(form).getByLabelText('空间名称'), { target: { value: '严格模式' } })
    await act(async () => {
      fireEvent.click(within(form).getByRole('button', { name: /创建/ }))
    })
    expect(await screen.findByRole('alert')).toHaveTextContent('创建空间失败')
    const retryForm = screen.getByRole('group', { name: '新建空间' })
    const retryButton = within(retryForm).getByRole('button', { name: /创建/ })
    expect(retryButton).not.toBeDisabled()
    expect(within(retryForm).getByLabelText('空间名称')).not.toBeDisabled()
    await act(async () => {
      fireEvent.click(retryButton)
    })
    await waitFor(() => expect(screen.queryByRole('group', { name: '新建空间' })).toBeNull())
    expect(await screen.findByRole('button', { name: '严格模式' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    expect(attempts).toBe(2)
  })

  it('remeasures the virtual window when preceding content changes height', async () => {
    const docs = Array.from({ length: 300 }, (_, index) =>
      document(`d${index + 1}`, 's1', `文档 ${String(index + 1).padStart(3, '0')}`, 1, 20),
    )
    setupIpc({ spaces: [space('s1', '大课程')], documents: docs })
    let precedingHeight = 300
    const scrollTop = 500
    const rect = (top: number) =>
      ({
        top,
        left: 0,
        right: 0,
        bottom: top,
        width: 0,
        height: 0,
        x: 0,
        y: 0,
        toJSON() {
          return this
        },
      }) as DOMRect
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement,
    ) {
      if (this.hasAttribute('data-library-scroll')) return rect(0)
      if (this.classList.contains('virtual-list')) return rect(precedingHeight - scrollTop)
      return rect(0)
    })
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function (
      this: HTMLElement,
    ) {
      return this.hasAttribute('data-library-scroll') ? 200 : 0
    })
    let observerCallback: (() => void) | undefined
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(callback: ResizeObserverCallback) {
          observerCallback = () => callback([], {} as ResizeObserver)
        }
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    )
    const view = render(
      <div data-library-scroll>
        <SidebarLibrary />
      </div>,
    )
    const scroller = view.container.querySelector('[data-library-scroll]') as HTMLElement
    Object.defineProperty(scroller, 'scrollTop', {
      value: scrollTop,
      writable: true,
      configurable: true,
    })
    await act(async () => {
      await loadLibrary()
    })
    expect(screen.queryByRole('button', { name: /^文档 021/ })).toBeNull()
    expect(screen.getByRole('button', { name: /^文档 003/ })).toBeVisible()
    expect((view.container.querySelector('.virtual-spacer') as HTMLElement).style.height).toBe(
      '64px',
    )
    precedingHeight = 100
    await act(async () => {
      observerCallback?.()
    })
    expect(screen.getByRole('button', { name: /^文档 021/ })).toBeVisible()
    expect((view.container.querySelector('.virtual-spacer') as HTMLElement).style.height).toBe(
      '256px',
    )
  })

  it('ignores stale load failures after a local mutation succeeds', async () => {
    const ipc = setupIpc({
      spaces: [space('s1', '课程')],
      documents: [document('d1', 's1', '旧文档一'), document('d2', 's1', '旧文档二')],
    })
    await renderLoaded()
    const spacesGate = deferred<any>()
    const docsGate = deferred<any>()
    ipc.routes['spaces.list'] = () => spacesGate.promise
    ipc.routes['documents.list'] = () => docsGate.promise
    let pendingLoad!: Promise<void>
    act(() => {
      pendingLoad = loadLibrary()
    })
    await act(async () => {
      await deleteDocument('d1')
    })
    await act(async () => {
      spacesGate.resolve({ ok: false, error: { code: 'STORAGE_ERROR', message: 'failed' } })
      docsGate.resolve({ ok: false, error: { code: 'STORAGE_ERROR', message: 'failed' } })
      await pendingLoad
    })
    expect(useShell.getState().status).toBe('ready')
    expect(useShell.getState().documents.map((doc) => doc.id)).toEqual(['d2'])

    const rejectSpaces = deferred<any>()
    const rejectDocs = deferred<any>()
    ipc.routes['spaces.list'] = () => rejectSpaces.promise
    ipc.routes['documents.list'] = () => rejectDocs.promise
    let rejectedLoad!: Promise<void>
    act(() => {
      rejectedLoad = loadLibrary()
    })
    await act(async () => {
      await deleteDocument('d2')
    })
    await act(async () => {
      rejectSpaces.reject(new Error('network down'))
      rejectDocs.reject(new Error('network down'))
      await rejectedLoad
    })
    expect(useShell.getState().status).toBe('ready')
    expect(useShell.getState().documents).toEqual([])
  })
})
