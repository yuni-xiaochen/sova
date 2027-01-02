// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Achievement, SaveAchievement } from '../../../../shared/portfolio.ts'
import { WorkbenchShell } from '../shell/WorkbenchShell.tsx'
import { useShell } from '../shell/store.ts'
import { blank, useOrganizer } from '../spaces/organizer.ts'
import { copyOptions, newForm, preview, saveRequest } from './model.ts'
import { Impact } from './Impact.tsx'

const term = { id: 'term', name: '大二秋季', startsOn: '2026-09-01', endsOn: '2027-01-31' }
const original: Achievement = {
  id: 'result', revision: 1, title: '夜行路线研究', work: '团队整理了路线', contribution: '我绘制地图',
  outcome: '提交论文', reflection: '下次尽早试访', type: 'paper', day: '2026-10-09', draft: false,
  count: 2, evidence: [
    { ref: { kind: 'pdf', id: 'paper', page: 3 }, title: '论文', missing: false },
    { ref: { kind: 'record', id: 'record' }, title: '我的日记', missing: true },
  ],
}

function setup(override?: (key: string, args: unknown) => unknown) {
  let item = original
  const invoke = vi.fn(async (key: string, args: unknown) => {
    const value = override?.(key, args)
    if (value !== undefined) return value
    if (key === 'portfolio.save') {
      const change = args as SaveAchievement
      item = { ...item, ...change, id: 'result', revision: 2,
        count: change.evidence.length, evidence: change.evidence.map((ref) => ({ ref, title: '原件', missing: false })) }
      return { ok: true, data: item }
    }
    const data: Record<string, unknown> = {
      'spaces.list': [{ id: 's', name: '建模组', category: 'research' }],
      'spaces.organizer': { ...blank, semesters: [term] }, 'documents.list': [],
      'settings.get': { theme: 'light' }, 'portfolio.list': { items: [item], total: 1 },
      'portfolio.get': item, 'portfolio.impact': 2,
      'portfolio.materials': (args as { kind?: string })?.kind === 'pdf' ?
        [{ id: 'new', title: '补充报告', pages: 4 }] : [{ id: 'record', title: '原记录' }],
    }
    return { ok: true, data: data[key] }
  })
  vi.stubGlobal('sova', { invoke, on: () => () => {} })
  useShell.setState({ view: 'portfolio' })
  render(<WorkbenchShell />)
  return invoke
}

beforeEach(() => {
  vi.stubGlobal('matchMedia', () => Object.assign(new EventTarget(), { matches: false }))
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(1000)
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1000)
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
})
afterEach(() => {
  cleanup()
  useShell.setState(useShell.getInitialState(), true)
  useOrganizer.setState(useOrganizer.getInitialState(), true)
  window.localStorage.clear()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})


it('retains page references, strips sensitive lines, excludes missing and unchecked material', () => {
  const rows = copyOptions({ ...original, work: '小组报告\nC:\\private\\a.pdf\n密钥：private' })
  expect(preview(rows, new Set(['work', 'pdf:paper:3', 'record:record:']))).toBe('做了什么｜小组报告\n\nPDF｜论文 · 第 3 页')
  expect(preview(rows, new Set())).toBe('')
  expect(saveRequest({ ...newForm(), originId: 'removed' }, true).originId).toBeUndefined()
})

it('handles loading, retry, empty state and combined filters without fetching every card', async () => {
  let finish!: (result: unknown) => void
  const pending = new Promise((done) => { finish = done })
  let count = 0
  const api = setup((key) => key === 'portfolio.list' ? ++count === 1 ? pending : { ok: true, data: { total: 0, items: [] } } : undefined)
  expect(screen.getByLabelText('正在加载成果')).toBeVisible()
  await act(async () => finish({ ok: false }))
  fireEvent.click(await screen.findByText('重试'))
  expect(await screen.findByText('把一次经历整理成作品')).toBeVisible()
  for (const [name, value] of [['全部学期', 'term'], ['全部方向', 'research'], ['全部类型', 'paper'], ['全部空间', 's']]) {
    fireEvent.change(await screen.findByLabelText(name), { target: { value } })
  }
  expect(await screen.findByText('没有符合条件的成果')).toBeVisible()
  expect(api).toHaveBeenCalledWith('portfolio.list', {
    offset: 0, type: 'paper', area: 'research', spaceId: 's', from: term.startsOn, to: term.endsOn,
  })
  expect(api.mock.calls.some(([key]) => key === 'cards.list')).toBe(false)
  fireEvent.click(screen.getByText('重置筛选'))
  expect(await screen.findByText('把一次经历整理成作品')).toBeVisible()
})

it('keeps the draft after failure, supports title-only saves and blocks duplicate submits', async () => {
  let first = true
  const api = setup((key) => {
    if (key === 'portfolio.save' && first) { first = false; return { ok: false, error: { code: 'STORAGE_ERROR' } } }
  })
  fireEvent.click(await screen.findByText('新建成果'))
  const title = await screen.findByLabelText('成果标题')
  await waitFor(() => expect(title).toHaveFocus())
  fireEvent.change(title, { target: { value: '田野笔记' } })
  fireEvent.keyDown(title, { key: 'Enter', keyCode: 229 })
  expect(api.mock.calls.some(([key]) => key === 'portfolio.save')).toBe(false)
  fireEvent.click(screen.getByText('存为草稿'))
  expect(await screen.findByText(/未能保存/)).toBeVisible()
  expect(title).toHaveValue('田野笔记')
  const save = screen.getByText('存为草稿')
  fireEvent.click(save)
  fireEvent.click(save)
  expect(await screen.findByRole('heading', { name: '田野笔记' })).toBeVisible()
  expect(api.mock.calls.filter(([key]) => key === 'portfolio.save')).toHaveLength(2)
  expect(api).toHaveBeenCalledWith('portfolio.save', expect.objectContaining({ title: '田野笔记', draft: true, evidence: [] }))
})

it('repairs a broken reference, validates page bounds and refreshes details after saving', async () => {
  const api = setup()
  fireEvent.click(await screen.findByText(original.title))
  fireEvent.click(await screen.findByText('材料已失效 · 重新关联'))
  fireEvent.click(await screen.findByText('已失效 · 重新关联'))
  fireEvent.click(await screen.findByText('PDF'))
  fireEvent.click(await screen.findByText('补充报告'))
  const page = screen.getByLabelText('原文页码')
  fireEvent.change(page, { target: { value: '5' } })
  expect(screen.getByText('确认替换')).toBeDisabled()
  fireEvent.change(page, { target: { value: '2' } })
  fireEvent.click(screen.getByText('确认替换'))
  fireEvent.change(screen.getByLabelText('我负责什么'), { target: { value: '我绘制了两张地图' } })
  fireEvent.click(screen.getByText('保存成果'))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(await within(screen.getByRole('main')).findByText('我绘制了两张地图')).toBeVisible()
  expect(screen.queryByText('材料已失效 · 重新关联')).toBeNull()
  expect(api).toHaveBeenCalledWith('portfolio.save', expect.objectContaining({
    id: original.id, revision: 1, evidence: [original.evidence[0].ref, { kind: 'pdf', id: 'new', page: 2 }],
  }))
})

it('collects the same record once and copies exactly the preview with explicit source selection', async () => {
  const api = setup()
  const writeText = vi.fn().mockResolvedValue(undefined)
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
  try {
    fireEvent.click(await screen.findByText('原记录'))
    fireEvent.click(await screen.findByText('复制预览'))
    const modal = within(screen.getByRole('dialog'))
    expect(modal.getByText('下次改进什么').closest('label')?.querySelector('input')).not.toBeChecked()
    expect(modal.queryByText('我的日记')).toBeNull()
    fireEvent.click(modal.getByText('PDF · 论文 · 第 3 页'))
    const expected = modal.getByLabelText('复制内容').textContent
    expect(expected).toContain('论文 · 第 3 页')
    expect(expected).not.toContain(original.reflection)
    fireEvent.click(modal.getByText('复制所选'))
    expect(await modal.findByText('已复制')).toBeVisible()
    expect(writeText).toHaveBeenCalledWith(expected)
    expect(api.mock.calls.some(([key]) => key === 'portfolio.save')).toBe(false)
  } finally { Reflect.deleteProperty(navigator, 'clipboard') }
})

it('warns about the number of affected achievements on source deletion', async () => {
  vi.stubGlobal('sova', { invoke: async () => ({ ok: true, data: 2 }) })
  render(<Impact kind="pdf" id="paper" />)
  expect(await screen.findByText(/2 项成果/)).toBeVisible()
})
