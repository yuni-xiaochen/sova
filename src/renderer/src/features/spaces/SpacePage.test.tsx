// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { SpaceChange, SpaceOrganizer } from '../../../../shared/spaces.ts'
import type { KnowledgeCard } from '../../../../shared/knowledge.ts'
import { WorkbenchShell } from '../shell/WorkbenchShell.tsx'
import { useShell } from '../shell/store.ts'
import { blank, organizeList, useOrganizer } from './organizer.ts'

const spaces = [
  { id: 'art', name: '摄影社', category: 'interest' as const, semester: '秋季' },
  { id: 'music', name: '广播站', category: 'interest' as const },
].map((s) => ({ ...s, createdAt: '2026-09-01', updatedAt: '2026-09-01' }))
const term = { id: 'a', name: '秋季', startsOn: '2026-09-01', endsOn: '2027-01-02' }
const initial: SpaceOrganizer = {
  ...blank, semesters: [term, { ...term, id: 'b', startsOn: '2025-09-01', endsOn: '2026-01-02' }],
  selection: 'all', links: [{ spaceId: 'music', semesterId: 'a' }],
}

function setup() {
  let state = initial
  const fields = { body: '', relatedCardIds: [], createdAt: term.startsOn, updatedAt: term.startsOn }
  const cards: KnowledgeCard[] = [
    { ...fields, id: 'private', tags: ['sova:journal', 'sova:area:interest'], title: '未归类笔记' },
    { ...fields, id: 'other', tags: ['sova:journal', 'sova:space:music'], title: '广播站记录' },
  ]
  const update = vi.fn(async (change: SpaceChange) => {
    if (change.action === 'favorite') state = { ...state, favorites: change.value ? [change.spaceId] : [] }
    if (change.action === 'visit') state = { ...state, recent: [{ spaceId: change.spaceId }] }
    if (change.action === 'clearRecent') state = { ...state, recent: [] }
    if (change.action === 'select') state = { ...state, selection: change.selection }
    if (change.action === 'assign') state = { ...state, links: [
      ...state.links.filter((link) => link.spaceId !== change.spaceId),
      ...change.semesterIds.map((semesterId) => ({ semesterId, spaceId: change.spaceId })),
    ] }
    return { ok: true, data: state }
  })
  const invoke = vi.fn(async (channel: string, request: unknown) => {
    if (channel === 'spaces.organize') return update(request as SpaceChange)
    if (channel === 'spaces.organizer') return { ok: true, data: state }
    if (channel === 'spaces.list') return { ok: true, data: spaces }
    if (channel === 'documents.list') return { ok: true, data: [
      { id: 'paper', spaceId: 'art', title: '拍摄手册', lastReadPage: 4, pageCount: 8 },
    ] }
    if (channel === 'cards.list') return { ok: true, data: [...cards] }
    if (channel === 'cards.create') {
      cards.push({ ...fields, ...(request as Pick<KnowledgeCard, 'title' | 'body' | 'tags'>), id: 'new' })
      return { ok: true, data: cards.at(-1) }
    }
    return { ok: true, data: { theme: 'light' } }
  })
  vi.stubGlobal('sova', { invoke, on: () => () => {} })
  render(<WorkbenchShell />)
  fireEvent.click(screen.getByRole('button', { name: '个人空间' }))
  return { update, invoke }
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

const main = () => within(screen.getByRole('main'))

it('keeps legacy labels unassigned and includes both dates, with an all-spaces fallback', () => {
  const auto = { ...initial, selection: 'auto' as const }
  expect(organizeList(spaces, auto, term.startsOn).visible).toEqual([spaces[1]])
  expect(organizeList(spaces, auto, term.endsOn).visible).toEqual([spaces[1]])
  expect(organizeList(spaces, auto, '2027-02-01').visible).toEqual(spaces)
  expect(organizeList(spaces, { ...initial, selection: 'unassigned' }, term.startsOn).visible).toEqual([spaces[0]])
})

it('shows a skeleton, offers a retry after a failed load and opens the empty directory', async () => {
  let fail!: () => void
  const first = new Promise((resolve) => { fail = () => resolve({ ok: false }) })
  const load = vi.fn().mockReturnValueOnce(first).mockResolvedValue({ ok: true, data: blank })
  vi.stubGlobal('sova', {
    on: () => () => {},
    invoke: async (channel: string) => channel === 'spaces.organizer' ? load() : { ok: true, data: [] },
  })
  render(<WorkbenchShell />)
  fireEvent.click(screen.getByRole('button', { name: '个人空间' }))
  expect(main().getByLabelText('正在加载空间')).toBeVisible()
  fail()
  expect(await main().findByRole('alert')).toHaveTextContent('学期和收藏暂时不可用')
  fireEvent.click(main().getByRole('button', { name: '重试' }))
  expect(await main().findByRole('button', { name: '创建第一个空间' })).toBeEnabled()
  expect(main().queryByRole('alert')).toBeNull()
  expect(main().queryByLabelText('当前学期')).toBeNull()
  expect(load).toHaveBeenCalledTimes(2)
})

it('assigns multiple semesters by id, stars a space and clears visits without deleting it', async () => {
  const { update } = setup()
  fireEvent.click(await main().findByRole('button', { name: '设置学期 摄影社' }))
  const dialog = within(await screen.findByRole('dialog'))
  expect(dialog.getByText(/原学期备注/)).toBeVisible()
  const boxes = dialog.getAllByRole('checkbox')
  expect(boxes[0]).not.toBeChecked()
  for (const box of boxes) fireEvent.click(box)
  fireEvent.click(dialog.getByText('保存归属'))
  await screen.findByRole('main')
  await main().findByText('跨 2 个学期')
  expect(update).toHaveBeenCalledWith({ action: 'assign', spaceId: 'art', semesterIds: ['a', 'b'] })
  fireEvent.click(main().getByRole('button', { name: '收藏 摄影社' }))
  await main().findByRole('button', { name: '取消收藏 摄影社' })
  fireEvent.click(main().getByText('摄影社'))
  fireEvent.click(await screen.findByRole('button', { name: '清空最近访问' }))
  await waitFor(() => expect(useOrganizer.getState().data.recent).toEqual([]))
  expect(useOrganizer.getState().data.favorites).toEqual(['art'])
  expect(useShell.getState().spaces).toHaveLength(2)
})

it('finds a space outside the active semester, isolates records, and restores the tab after navigation', async () => {
  const { invoke, update } = setup()
  const picker = await main().findByLabelText('当前学期')
  expect(update).not.toHaveBeenCalled()
  fireEvent.change(picker, { target: { value: 'a' } })
  await waitFor(() => expect(main().queryByText('摄影社')).toBeNull())
  fireEvent.click(screen.getByRole('button', { name: '搜索' }))
  fireEvent.change(await main().findByLabelText('搜索工作区'), { target: { value: '摄影社' } })
  fireEvent.click(await main().findByText('摄影社'))
  expect(main().queryByText('未归类笔记')).toBeNull()
  expect(main().queryByText('广播站记录')).toBeNull()
  fireEvent.click(main().getByRole('button', { name: '查看资料详情 拍摄手册' }))
  expect(screen.getByText('阅读至第 4 页')).toBeVisible()
  fireEvent.click(main().getByRole('button', { name: '记录' }))
  fireEvent.click(main().getByRole('button', { name: '写记录' }))
  fireEvent.click(await screen.findByRole('button', { name: '分类与空间' }))
  expect(await screen.findByLabelText('所属空间')).toHaveValue('art')
  fireEvent.change(screen.getByLabelText('标题'), { target: { value: '第一次拍星空' } })
  fireEvent.click(screen.getByRole('button', { name: '保存' }))
  await screen.findByRole('main')
  await main().findByText('第一次拍星空')
  expect(invoke).toHaveBeenCalledWith('cards.create', expect.objectContaining({
    tags: ['sova:journal', 'sova:area:interest', 'sova:space:art'],
  }))
  act(() => useShell.getState().move('back'))
  expect(await main().findByLabelText('搜索工作区')).toHaveValue('摄影社')
  act(() => useShell.getState().move('forward'))
  expect(main().getByRole('button', { name: '记录' })).toHaveAttribute('aria-pressed', 'true')
  expect(useOrganizer.getState().data.selection).toEqual({ semesterId: 'a' })
})

it('keeps the semester form open on invalid dates and failed saves', async () => {
  const { update } = setup()
  fireEvent.click(await main().findByRole('button', { name: '管理学期' }))
  fireEvent.click(await screen.findByText('新建学期'))
  const name = screen.getByLabelText('学期名称')
  fireEvent.change(name, { target: { value: '夏季' } })
  fireEvent.keyDown(name, { key: 'Enter', keyCode: 229 })
  expect(screen.queryByRole('alert')).toBeNull()
  fireEvent.change(screen.getByLabelText('开始日期'), { target: { value: '2027-07-02' } })
  fireEvent.change(screen.getByLabelText('结束日期'), { target: { value: '2027-07-01' } })
  fireEvent.click(screen.getByText('保存学期'))
  expect(screen.getByText('结束日期不能早于开始日期')).toBeVisible()
  expect(update).not.toHaveBeenCalled()
  fireEvent.change(screen.getByLabelText('结束日期'), { target: { value: '2027-08-01' } })
  update.mockRejectedValueOnce(new Error('offline'))
  fireEvent.click(screen.getByText('保存学期'))
  expect(await screen.findByText('学期保存失败，请重试')).toBeVisible()
  expect(name).toHaveValue('夏季')
})
