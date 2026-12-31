// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { WorkbenchShell } from '../shell/WorkbenchShell.tsx'
import { useShell } from '../shell/store.ts'
import { blank, useOrganizer } from '../spaces/organizer.ts'
import { localDay } from '../workspace/entries.ts'
import { layout, windowRange } from './model.ts'

const term = { id: 's', name: '春季', startsOn: '2024-02-20', endsOn: '2024-07-01' }
const event = { day: '2024-02-29', milestone: true, inferred: false }
const item = {
  ...event, id: 'leap', kind: 'journal' as const, title: '第一次演出', done: false, area: 'interest' as const,
  spaceId: 'music', createdAt: '2026-03-12T12:00:00',
}
const card = { id: item.id, title: item.title, event, createdAt: item.createdAt, body: '我的独奏',
  tags: ['民乐', 'sova:journal', 'sova:area:interest', 'sova:space:music'] }

function setup(override?: (key: string, args: unknown) => unknown) {
  const invoke = vi.fn(async (key: string, args: unknown) => {
    const result = override?.(key, args)
    if (result !== undefined) return result
    const data: Record<string, unknown> = {
      'spaces.list': [{ id: 'music', name: '民乐团', category: 'interest' }],
      'spaces.organizer': { ...blank, semesters: [term] },
      'documents.list': [], 'settings.get': { theme: 'light' },
      'cards.home': { cards: [], goalCount: 0, noteCount: 0, hasCards: true, memory: item },
      'cards.list': [card], 'cards.calendar': [event.day], 'cards.timeline': { items: [item] },
      'cards.get': card, 'cards.update': card, 'cards.create': card,
    }
    return { ok: true, data: data[key] }
  })
  vi.stubGlobal('sova', { invoke, on: () => () => {} })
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

const main = () => within(screen.getByRole('main'))
const enter = () => fireEvent.click(screen.getByRole('button', { name: '成长时间线' }))

it('groups a split month by semester, covers unknown days and bounds a deep scroll window', () => {
  const result = layout([item, { ...item, day: '2024-02-19' }, { ...item, day: '' }], [term])
  expect(result.rows.map((row) => row.header?.term)).toEqual([term.name, '', ''])
  expect(result.rows.at(-1)?.header?.month).toBe('日期未知')
  const { rows } = layout(Array(10000).fill(item), [term])
  const [from, to] = windowRange(rows, rows[9182].top + 7, 750)
  expect(from).toBeLessThan(9182)
  expect(to).toBeGreaterThan(9192)
  expect(to - from).toBeLessThan(25)
})

it('loads only summaries until selection and returns focus without fetching the full library', async () => {
  const api = setup()
  enter()
  const open = (await main().findByText(item.title)).closest('button')!
  expect(await main().findByText(term.name)).toBeVisible()
  expect(api.mock.calls.some(([key]) => ['cards.list', 'cards.get'].includes(key))).toBe(false)
  fireEvent.click(open)
  expect(await screen.findByText(card.body)).toBeVisible()
  expect(api).toHaveBeenCalledWith('cards.get', { cardId: card.id })
  expect(screen.getByText(/发生于/)).toHaveTextContent(item.day)
  expect(screen.getByText(/创建于/)).toHaveTextContent('2026-03-12')
  fireEvent.keyDown(window, { key: 'Escape' })
  expect(open).toHaveFocus()
  fireEvent.change(screen.getByLabelText('全部学期'), { target: { value: term.id } })
  fireEvent.change(screen.getByLabelText('全部方向'), { target: { value: item.area } })
  fireEvent.change(screen.getByLabelText('全部空间'), { target: { value: item.spaceId } })
  fireEvent.click(screen.getByRole('button', { name: '里程碑' }))
  await main().findByText(item.title)
  expect(api).toHaveBeenCalledWith('cards.timeline', expect.objectContaining({
    from: term.startsOn, to: term.endsOn, area: item.area, spaceId: item.spaceId, milestonesOnly: true,
  }))
  fireEvent.click(screen.getByRole('button', { name: '写记录' }))
  fireEvent.click(await screen.findByLabelText('分类与空间'))
  expect(screen.getByLabelText('所属空间')).toHaveValue(item.spaceId)
  fireEvent.click(screen.getByLabelText('设置发生日期'))
  const dialog = within(screen.getByRole('dialog'))
  fireEvent.change(dialog.getByLabelText('发生日期'), { target: { value: '' } })
  fireEvent.change(dialog.getByLabelText('标题'), { target: { value: item.title } })
  expect(dialog.getByText('保存')).toBeDisabled()
  fireEvent.change(dialog.getByLabelText('发生日期'), { target: { value: item.day } })
  fireEvent.click(dialog.getByText('里程碑'))
  fireEvent.click(dialog.getByText('保存'))
  expect(api).toHaveBeenCalledWith('cards.create', expect.objectContaining({
    event: { day: item.day, milestone: true }, tags: ['sova:journal', 'sova:area:interest', 'sova:space:music'],
  }))
  expect(await screen.findByText(/2024-02-29 · 校园实践/)).toBeVisible()
}, 15000)

it('links the anniversary to the original day and edits the same card without dropping user tags', async () => {
  const api = setup()
  await screen.findByText('往年今天')
  expect(api).toHaveBeenCalledWith('cards.home', { day: localDay(new Date()) })
  fireEvent.click(main().getByText(item.title))
  expect(await main().findByText(item.title)).toBeVisible()
  expect(api).toHaveBeenCalledWith('cards.list', { day: item.day })
  expect(screen.getByLabelText(item.day)).toHaveAttribute('aria-pressed', 'true')
  fireEvent.click(screen.getByText('编辑这条记录'))
  const date = await screen.findByLabelText('发生日期')
  expect(date).toHaveValue(item.day)
  fireEvent.change(date, { target: { value: '2023-12-31' } })
  fireEvent.click(screen.getByText('保存'))
  expect(api).toHaveBeenCalledWith('cards.update', expect.objectContaining({
    cardId: item.id, tags: card.tags, event: { day: '2023-12-31', milestone: true },
  }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
})

it('recovers from an unavailable list and distinguishes a filtered empty result', async () => {
  let resolve!: (value: unknown) => void
  const first = new Promise((done) => { resolve = done })
  let count = 0
  setup((key) => key === 'cards.timeline' ? ++count === 1 ? first : { ok: true, data: { items: [] } } : undefined)
  enter()
  expect(screen.getByLabelText('正在加载时间线')).toBeVisible()
  await act(async () => resolve({ ok: false }))
  fireEvent.click(await screen.findByText('重试'))
  expect(await screen.findByText('记下第一件事')).toBeVisible()
  fireEvent.click(screen.getByText('里程碑'))
  expect(await screen.findByText('没有符合筛选条件的经历')).toBeVisible()
  fireEvent.click(screen.getByText('清除筛选'))
  expect(await screen.findByText('记下第一件事')).toBeVisible()
})

it('shows an inferred date and never invents a completion day for old goals', async () => {
  const goal = { ...card, tags: ['sova:goal', 'sova:done'], event: { ...event, inferred: true } }
  const api = setup((key) => key === 'cards.get' ? { ok: true, data: goal } : undefined)
  enter()
  fireEvent.click(await main().findByText(item.title))
  expect(await screen.findByText(/按创建日/)).toBeVisible()
  expect(screen.getByText('已完成 · 日期未知')).toBeVisible()
  fireEvent.click(screen.getByText('重新开启'))
  await waitFor(() => expect(api).toHaveBeenCalledWith('cards.update', { cardId: item.id, tags: ['sova:goal'] }))
})

it('keeps the exact title visible among pages of similarly named records and searches by occurrence day', async () => {
  const similar = Array.from({ length: 32 }, (_, index) => ({
    ...card, id: 'row' + index, title: card.title + ' · ' + index, event: { ...event, day: '2026-01-01' },
  }))
  setup((key) => key === 'cards.list' ? { ok: true, data: [card, ...similar] } : undefined)
  fireEvent.keyDown(window, { ctrlKey: true, key: 'k' })
  const input = await screen.findByLabelText('搜索工作区')
  fireEvent.change(input, { target: { value: card.title } })
  expect(await main().findByText(card.title)).toBeVisible()
  fireEvent.change(input, { target: { value: event.day } })
  await waitFor(() => expect(main().queryByText('下一页')).toBeNull())
  expect(main().getByText(card.title)).toBeVisible()
  expect(main().queryByText(similar[0].title)).toBeNull()
})
