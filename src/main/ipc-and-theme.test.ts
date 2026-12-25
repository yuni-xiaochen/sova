import { randomUUID } from 'node:crypto'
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
  const settings = await openSettings(dir)
  const handle = vi.fn()
  const send = vi.fn()
  const sender = { mainFrame: {}, send, isDestroyed: () => false } as unknown as WebContents
  const event = { sender, senderFrame: sender.mainFrame } as IpcMainInvokeEvent
  const applyTheme = vi.fn()
  registerIpc({ handle }, settings, () => sender, applyTheme)
  const handlers = new Map(handle.mock.calls.map(([name, fn]) => [name, fn]))
  function invoke(...[channel, request]: IpcInvokeArgs) {
    return handlers.get(channel)(event, request)
  }
  return { dir, settings, handlers, invoke, send, applyTheme }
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

it('persists only the key flag, merges concurrent updates, clears keys and sanitizes disk reads', async () => {
  const { dir, invoke, applyTheme } = await host()
  const apiKey = randomUUID()
  const [updated] = await Promise.all([
    invoke('settings.update', { providers: { deepseek: { apiKey, model: 'demo' } } }),
    invoke('settings.update', { theme: 'dark' }),
  ])
  expect(applyTheme).toHaveBeenCalledWith('dark')
  const file = join(dir, 'settings.json')
  const disk = await readFile(file, 'utf8')
  const saved = JSON.parse(disk)
  expect(saved.theme).toBe('dark')
  for (const value of [updated.data, (await invoke('settings.get')).data, saved]) {
    expect(value.providers.deepseek).toMatchObject({ model: 'demo', hasApiKey: true })
    expect(value.providers.deepseek).not.toHaveProperty('apiKey')
    expect(JSON.stringify(value)).not.toContain(apiKey)
  }
  expect(disk).not.toContain(apiKey)
  saved.providers.deepseek.apiKey = apiKey
  await writeFile(file, JSON.stringify(saved))
  expect(JSON.stringify((await openSettings(dir)).get())).not.toContain(apiKey)
  const cleared = await invoke('settings.update', { providers: { deepseek: { apiKey: null } } })
  expect(cleared.data.providers.deepseek.hasApiKey).toBe(false)
  expect((await openSettings(dir)).get().providers.deepseek.hasApiKey).toBe(false)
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
