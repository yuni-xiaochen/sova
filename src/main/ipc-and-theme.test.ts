import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { IpcMainInvokeEvent, WebContents } from 'electron'
import { afterEach, expect, it, vi } from 'vitest'
import { parseSidebarColors } from '../../theme-tokens.ts'
import { IPC_INVOKE_CHANNELS, type IpcInvokeArgs, type SovaIpcApi } from '../shared/ipc.ts'
import { registerIpc } from './ipc/index.ts'
import { createLibrary } from './ipc/library.ts'
import { openSettings } from './ipc/settings.ts'
import { developmentEntry } from './renderer-url.ts'

vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof import('node:fs/promises')>()
  return { ...fs, readFile: vi.fn(fs.readFile) }
})

const bridge = vi.hoisted(() => ({
  contextBridge: { exposeInMainWorld: vi.fn() },
  ipcRenderer: { invoke: vi.fn(), on: vi.fn(), removeListener: vi.fn() },
}))
vi.mock('electron', () => bridge)

const directories: string[] = []
afterEach(async () => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  for (const dir of directories.splice(0)) await rm(dir, { recursive: true, force: true })
})

async function host() {
  const dir = await mkdtemp(join(tmpdir(), 'sova-test-'))
  directories.push(dir)
  const applyTheme = vi.fn()
  const settings = await openSettings(dir, applyTheme)
  const handle = vi.fn()
  function newWindow() {
    return Object.assign(new EventEmitter(), {
      mainFrame: {},
      send: vi.fn(),
      isDestroyed: vi.fn(() => false),
    })
  }
  const original = newWindow()
  let active = original
  function replaceWindow() {
    active = newWindow()
    return active
  }
  registerIpc({ handle }, settings, () => active as unknown as WebContents)
  const handlers = new Map(handle.mock.calls.map(([name, fn]) => [name, fn]))
  function raw(channel: string, ...args: unknown[]) {
    const sender = active as unknown as WebContents
    const event = { sender, senderFrame: sender.mainFrame } as IpcMainInvokeEvent
    return handlers.get(channel)(event, ...args)
  }
  function invoke(...[channel, ...args]: IpcInvokeArgs) {
    return raw(channel, ...args)
  }
  return {
    dir,
    settings,
    handlers,
    invoke,
    raw,
    send: original.send,
    original,
    replaceWindow,
    applyTheme,
  }
}

it('extracts both window backgrounds from the actual tokens and fails on a missing token', async () => {
  const css = await readFile('src/renderer/src/styles/tokens.css', 'utf8')
  const colors = parseSidebarColors(css)
  expect(colors.light).toMatch(/^#[a-f0-9]{6}$/i)
  expect(colors.dark).toMatch(/^#[a-f0-9]{6}$/i)
  expect(colors.dark).not.toBe(colors.light)
  expect(() => parseSidebarColors(css.replace('--bg-sidebar', '--missing'))).toThrow()
})

it('only exposes the bridge allowlists and removes exactly the subscribed wrapper', async () => {
  vi.stubGlobal('document', { documentElement: { dataset: {} } })
  await import('../preload/index.ts')
  const { contextBridge, ipcRenderer } = bridge
  const [name, api] = contextBridge.exposeInMainWorld.mock.calls[0] as [string, SovaIpcApi]
  expect(name).toBe('sova')
  expect(Object.keys(api).sort()).toEqual(['invoke', 'on'])
  ipcRenderer.on.mockClear()
  const listener = vi.fn()
  // @ts-expect-error A compromised page can send a channel outside the TypeScript contract.
  expect(await api.invoke('invalid')).toMatchObject({
    ok: false,
    error: { code: 'PERMISSION_DENIED' },
  })
  // @ts-expect-error The runtime guard must also apply to event channels.
  api.on('invalid', listener)()
  expect(ipcRenderer.invoke).not.toHaveBeenCalled()
  expect(ipcRenderer.on).not.toHaveBeenCalled()
  await api.invoke('spaces.list')
  expect(ipcRenderer.invoke).toHaveBeenCalledWith('spaces.list')
  const off = api.on('agent.streamEvent', listener)
  const wrapper = ipcRenderer.on.mock.calls[0][1]
  wrapper({}, { sessionId: 'sample' })
  expect(listener).toHaveBeenCalledWith({ sessionId: 'sample' })
  off()
  expect(ipcRenderer.removeListener).toHaveBeenCalledWith('agent.streamEvent', wrapper)
})

it('registers all 20 handlers and returns only normalized errors', async () => {
  const { handlers, invoke, settings } = await host()
  expect(handlers.size).toBe(20)
  expect([...handlers.keys()].sort()).toEqual(Object.values(IPC_INVOKE_CHANNELS).sort())
  expect(await invoke('documents.importPdf', { spaceId: 'math' })).toEqual({
    ok: false,
    error: {
      code: 'INTERNAL_ERROR',
      message: 'PDF import is scheduled for M0.3',
      details: { milestone: 'M0.3' },
    },
  })
  vi.spyOn(settings, 'update').mockRejectedValue(new Error(tmpdir()))
  expect(await invoke('settings.update', {})).toEqual({
    ok: false,
    error: { code: 'INTERNAL_ERROR', message: 'Operation failed' },
  })
})

it('rejects key writes without persisting a flag or changing any other settings', async () => {
  const { dir, invoke, applyTheme } = await host()
  const file = join(dir, 'settings.json')
  const before = await invoke('settings.get')
  for (const apiKey of [randomUUID(), '', '  ']) {
    expect(
      await invoke('settings.update', {
        theme: 'dark',
        providers: { deepseek: { apiKey, model: 'demo' } },
      }),
    ).toEqual({
      ok: false,
      error: {
        code: 'INTERNAL_ERROR',
        message: 'API key storage is scheduled for M0.4',
        details: { milestone: 'M0.4' },
      },
    })
  }
  expect(applyTheme).not.toHaveBeenCalled()
  expect(await invoke('settings.get')).toEqual(before)
  await expect(readFile(file)).rejects.toMatchObject({ code: 'ENOENT' })
  const cleared = await invoke('settings.update', { providers: { deepseek: { apiKey: null } } })
  expect(cleared.data.providers.deepseek.hasApiKey).toBe(false)
  const disk = await readFile(file, 'utf8')
  expect(disk).not.toContain('"apiKey"')
  await invoke('settings.update', { providers: { 'openai-compatible': { apiKey: randomUUID() } } })
  expect(await readFile(file, 'utf8')).toBe(disk)
  const saved = JSON.parse(disk)
  saved.providers.deepseek.hasApiKey = true
  await writeFile(file, JSON.stringify(saved))
  const restored = await (await openSettings(dir)).get()
  expect(restored.providers.deepseek.hasApiKey).toBe(false)
})

it('reads only after all previously queued settings patches', async () => {
  const { invoke, applyTheme } = await host()
  const writes = [
    invoke('settings.update', { providers: { deepseek: { model: 'demo' } } }),
    invoke('settings.update', { theme: 'dark' }),
  ]
  const snapshot = await invoke('settings.get')
  expect(snapshot.data).toMatchObject({ theme: 'dark', providers: { deepseek: { model: 'demo' } } })
  expect(applyTheme).toHaveBeenCalledWith('dark')
  await Promise.all(writes)
})

it.each(['{broken', 'null', '{"theme":"unknown"}'])(
  'backs up damaged settings before saving defaults (%s)',
  async (raw) => {
    const { dir } = await host()
    const file = join(dir, 'settings.json')
    await writeFile(file, raw)
    const settings = await openSettings(dir)
    expect((await settings.get()).theme).toBe('system')
    expect(await readFile(file + '.corrupt', 'utf8')).toBe(raw)
    await settings.update({ theme: 'light' })
    expect((await (await openSettings(dir)).get()).theme).toBe('light')
    expect(await readFile(file + '.corrupt', 'utf8')).toBe(raw)
  },
)

it('prevents overwriting unread settings and merges after a successful retry', async () => {
  const { dir, settings } = await host()
  const file = join(dir, 'settings.json')
  await settings.update({ activeProvider: 'deepseek' })
  const original = await readFile(file, 'utf8')
  const denied = Object.assign(new Error('denied'), { code: 'EACCES' })
  vi.mocked(readFile).mockRejectedValueOnce(denied).mockRejectedValueOnce(denied)
  const reopened = await openSettings(dir)
  await expect(reopened.update({ theme: 'light' })).rejects.toMatchObject({
    error: { code: 'STORAGE_ERROR' },
  })
  expect(await readFile(file, 'utf8')).toBe(original)
  expect(await reopened.update({ theme: 'dark' })).toMatchObject({
    activeProvider: 'deepseek',
    theme: 'dark',
  })
})

it('updates progress, links highlights and cards, and respects cascade deletion', () => {
  const library = createLibrary()
  const [doc] = library['documents.list']({})
  const documentId = doc.id
  const spaceId = doc.spaceId
  expect(library['documents.updateProgress']({ documentId, lastReadPage: 2 }).lastReadPage).toBe(2)
  const anchor = { documentId, page: 2, exactQuote: '示例' }
  const h = library['highlights.create']({ anchor, color: 'green' })
  const card = library['cards.create']({
    title: '向量',
    body: '示例',
    tags: ['数学'],
    source: { documentId, documentTitle: doc.title, page: 2, highlightId: h.id },
  })
  library['highlights.update']({ highlightId: h.id, linkedCardId: card.id })
  expect(library['cards.search']({ query: '向量', tag: '数学', documentId })).toEqual([{ card }])
  expect(() => library['spaces.delete']({ spaceId })).toThrow()
  library['spaces.delete']({ spaceId, cascadeDocuments: true })
  expect(library['highlights.listByDocument']({ documentId })).toEqual([])
  expect(library['cards.list']({})[0].source).toBeUndefined()
})

it('cancels only the matching session and emits a single terminal CANCELLED event', async () => {
  const { invoke, send } = await host()
  vi.useFakeTimers()
  const ids = { sessionId: 'course', turnId: 'turn' }
  await invoke('agent.startTurn', { ...ids, role: 'tutor', prompt: '解释' })
  await invoke('agent.cancelTurn', { ...ids, sessionId: 'other' })
  vi.advanceTimersByTime(350)
  expect(send).toHaveBeenLastCalledWith(
    'agent.streamEvent',
    expect.objectContaining({
      event: expect.objectContaining({ type: 'delta.text' }),
    }),
  )
  expect(await invoke('agent.cancelTurn', ids)).toMatchObject({ data: { cancelled: true } })
  vi.runAllTimers()
  expect(send).toHaveBeenCalledTimes(3)
  expect(send).toHaveBeenLastCalledWith('agent.streamEvent', {
    sessionId: ids.sessionId,
    event: expect.objectContaining({ type: 'turn.error', turnId: ids.turnId, code: 'CANCELLED' }),
  })
})

it('rejects invalid arguments on every channel without mutating collections or starting turns', async () => {
  const { invoke, raw, send, applyTheme } = await host()
  const doc = { documentId: 'vectors' }
  const anchor = { ...doc, exactQuote: 'example', page: 1 }
  const card = (await invoke('cards.create', { title: 'keep', body: 'text' })).data
  const highlight = (await invoke('highlights.create', { anchor, color: 'green' })).data
  async function snapshot() {
    return JSON.stringify(
      await Promise.all([
        invoke('spaces.list'),
        invoke('documents.list', {}),
        invoke('highlights.listByDocument', doc),
        invoke('cards.list', {}),
        invoke('settings.get'),
      ]),
    )
  }
  const before = await snapshot()
  const bad: [string, ...unknown[]][] = [
    ['spaces.list', {}],
    ['spaces.create', { name: 'new', category: 'bad' }],
    ['spaces.delete', { spaceId: 'math', cascadeDocuments: 'false' }],
    ['spaces.delete', { id: 'math', cascadeDocuments: 'false' }],
    ['documents.list'],
    ['documents.list', new Date()],
    ['documents.list', {}, {}],
    ['documents.importPdf', { spaceId: 'math', tags: ['valid', 123] }],
    ['documents.updateProgress', { ...doc, lastReadPage: 49 }],
    ['documents.updateProgress', { ...doc, lastReadPage: 1.5 }],
    ['documents.delete', { documentId: null }],
    ['highlights.listByDocument', []],
    ['highlights.create', { anchor: { ...doc, page: 1 }, color: 'green' }],
    ['highlights.create', { anchor, color: 'blue' }],
    ['highlights.create', { anchor: { ...anchor, startOffset: 2, endOffset: 1 }, color: 'green' }],
    ['highlights.update', { highlightId: highlight.id, note: 'change', color: 'blue' }],
    ['highlights.delete', { highlightId: 5 }],
    ['cards.list', { tag: 42 }],
    ['cards.search', { query: 'keep', limit: -1 }],
    ['cards.create', { title: 'bad', body: 'text', relatedCardIds: 1 }],
    ['cards.create', { title: 'bad', body: 'text', relatedCardIds: ['id', 1] }],
    ['cards.update', { cardId: card.id, title: 'change', source: { ...doc, page: 0 } }],
    ['cards.delete', { cardId: card.id, extra: true }],
    ['agent.startTurn', { sessionId: 's', turnId: 't', prompt: 'test' }],
    ['agent.startTurn', { sessionId: 's', turnId: 't', prompt: 'test', role: 'invalid' }],
    ['agent.cancelTurn', {}],
    ['settings.get', null],
    ['settings.get', undefined, 'extra'],
    ['settings.update', { theme: 'unknown' }],
    ['settings.update', { activeProvider: 'unknown' }],
    ['settings.update', { providers: { unknown: {} } }],
    ['settings.update', { theme: 'light', providers: { deepseek: { apiKey: 1 } } }],
  ]
  expect(new Set(bad.map(([channel]) => channel)).size).toBe(20)
  for (const [channel, ...args] of bad) {
    expect(await raw(channel, ...args), channel).toMatchObject({
      ok: false,
      error: { code: 'INVALID_INPUT' },
    })
  }
  for (const cascadeDocuments of [undefined, false]) {
    expect(await invoke('spaces.delete', { spaceId: 'math', cascadeDocuments })).toMatchObject({
      error: { code: 'CONFLICT' },
    })
  }
  expect(await snapshot()).toBe(before)
  expect(send).not.toHaveBeenCalled()
  expect(applyTheme).not.toHaveBeenCalled()
  expect(await invoke('cards.delete', { cardId: card.id })).toMatchObject({ ok: true })
})

it.each([
  ['vectors', 49, 'INVALID_INPUT'],
  ['missing', 1, 'NOT_FOUND'],
] as const)(
  'rejects a reference to %s page %i before card or turn changes',
  async (documentId, page, code) => {
    const { invoke, send, original } = await host()
    const lastPage = { documentId: 'vectors', page: 48 }
    const created = await invoke('cards.create', {
      title: 'original',
      body: 'text',
      source: { ...lastPage, documentTitle: 'vectors' },
    })
    expect(created.ok).toBe(true)
    const before = structuredClone(await invoke('cards.list', {}))
    const patch = {
      title: 'changed',
      body: 'new',
      source: { documentId, documentTitle: 'vectors', page },
    }
    const failure = { ok: false, error: { code } }
    expect(await invoke('cards.create', patch)).toMatchObject(failure)
    expect(await invoke('cards.update', { cardId: created.data.id, ...patch })).toMatchObject(
      failure,
    )
    expect(await invoke('cards.list', {})).toEqual(before)

    vi.useFakeTimers()
    const ids = { sessionId: 's', turnId: 't' }
    const turn = { ...ids, role: 'tutor', prompt: 'explain' } as const
    const selection = { documentId, page, exactQuote: 'quote' }
    expect(await invoke('agent.startTurn', { ...turn, selection })).toMatchObject(failure)
    expect(vi.getTimerCount()).toBe(0)
    expect(original.listenerCount('destroyed')).toBe(0)
    expect(await invoke('agent.cancelTurn', ids)).toMatchObject({ data: { cancelled: false } })
    expect(send).not.toHaveBeenCalled()
    expect(
      await invoke('agent.startTurn', { ...turn, selection: { ...selection, ...lastPage } }),
    ).toMatchObject({ ok: true })
    vi.runAllTimers()
  },
)

it('clears all timers when the sender is destroyed and isolates replacement windows', async () => {
  const { original, replaceWindow, invoke } = await host()
  vi.useFakeTimers()
  const turn = { sessionId: 's', turnId: 'a', role: 'tutor', prompt: 'test' } as const
  await invoke('agent.startTurn', turn)
  await invoke('agent.startTurn', { ...turn, turnId: 'b' })
  expect(vi.getTimerCount()).toBe(2)
  const replacement = replaceWindow()
  vi.advanceTimersByTime(350)
  expect(replacement.send).not.toHaveBeenCalled()
  original.isDestroyed.mockReturnValue(true)
  original.emit('destroyed')
  expect(vi.getTimerCount()).toBe(0)
  vi.runAllTimers()
  expect(replacement.send).not.toHaveBeenCalled()
  expect(await invoke('agent.startTurn', turn)).toMatchObject({ ok: true })
  vi.runAllTimers()
  expect(replacement.send).toHaveBeenCalledTimes(6)
})

it('accepts only local HTTP development origins', () => {
  for (const origin of ['http://localhost:5173', 'https://127.0.0.1', 'http://[::1]']) {
    expect(developmentEntry(origin).origin).toBe(origin)
  }
  for (const input of [
    'bad',
    'file:///index.html',
    'https://localhost.test',
    'http://localhost@other.test',
    'ftp://localhost',
  ]) {
    expect(() => developmentEntry(input)).toThrow()
  }
})
