import { EventEmitter } from 'node:events'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { IpcMainInvokeEvent, WebContents } from 'electron'
import { afterEach, expect, it, vi } from 'vitest'
import { parseSidebarColors } from '../../theme-tokens.ts'
import { IPC_INVOKE_CHANNELS, type IpcInvokeArgs, type SovaIpcApi } from '../shared/ipc.ts'
import { registerIpc } from './ipc/index.ts'
import { openSettings } from './ipc/settings.ts'
import { developmentEntry } from './renderer-url.ts'
import { createStorageClient, type StorageService } from './storage/client.ts'
import { createStorageSecretStore, type SecretCipher } from './storage/secrets.ts'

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
const clients: StorageService[] = []
afterEach(async () => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  for (const client of clients.splice(0)) await client.close().catch(() => {})
  for (const dir of directories.splice(0)) await rm(dir, { recursive: true, force: true })
})

function fakeCipher(available = true): SecretCipher {
  const key = Buffer.from('sova-ipc-test-key')
  const xor = (input: Buffer) =>
    Buffer.from(input.map((byte, index) => byte ^ key[index % key.length]!))
  return {
    isAvailable: () => available,
    encryptString: (plainText) => xor(Buffer.from(plainText, 'utf8')),
    decryptString: (encrypted) => xor(Buffer.from(encrypted)).toString('utf8'),
  }
}

function makePdf(pageCount: number) {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Kids [${Array.from({ length: pageCount }, (_, i) => `${3 + i} 0 R`).join(' ')}] /Count ${pageCount} >>`,
  ]
  for (let i = 0; i < pageCount; i++) {
    objects.push('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>')
  }
  let body = '%PDF-1.4\n'
  objects.forEach((object, index) => {
    body += `${index + 1} 0 obj\n${object}\nendobj\n`
  })
  return Buffer.from(body + '%%EOF\n', 'latin1')
}

async function host(options: { cipher?: SecretCipher } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'sova-test-'))
  directories.push(dir)
  const cipher = options.cipher ?? fakeCipher(true)
  const storage = createStorageClient({
    dbPath: join(dir, 'sova.db'),
    workerUrl: new URL('./storage/worker.ts', import.meta.url),
  })
  clients.push(storage)
  const applyTheme = vi.fn()
  const settings = await openSettings(dir, applyTheme, {
    cipher,
    secrets: createStorageSecretStore(storage),
  })
  const choosePdfFile = vi.fn(async (): Promise<string | null> => null)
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
  registerIpc({ handle }, settings, () => active as unknown as WebContents, storage, choosePdfFile)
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
    storage,
    cipher,
    handlers,
    invoke,
    raw,
    send: original.send,
    original,
    replaceWindow,
    applyTheme,
    choosePdfFile,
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

it('registers all handlers and returns only normalized errors', async () => {
  const { handlers, invoke, settings, choosePdfFile } = await host()
  expect(handlers.size).toBe(Object.keys(IPC_INVOKE_CHANNELS).length)
  expect([...handlers.keys()].sort()).toEqual(Object.values(IPC_INVOKE_CHANNELS).sort())
  const space = (await invoke('spaces.create', { name: '课程', category: 'course' })).data
  expect(await invoke('documents.importPdf', { spaceId: space.id })).toEqual({
    ok: true,
    data: null,
  })
  expect(choosePdfFile).toHaveBeenCalledOnce()
  expect(await invoke('documents.importPdf', { spaceId: 'missing' })).toEqual({
    ok: false,
    error: { code: 'NOT_FOUND', message: 'Space not found' },
  })
  expect(choosePdfFile).toHaveBeenCalledOnce()
  vi.spyOn(settings, 'update').mockRejectedValue(new Error(tmpdir()))
  expect(await invoke('settings.update', {})).toEqual({
    ok: false,
    error: { code: 'INTERNAL_ERROR', message: 'Operation failed' },
  })
})

it('encrypts API keys through the injected cipher and rejects invalid or unavailable writes atomically', async () => {
  const { dir, invoke, applyTheme, storage } = await host()
  const file = join(dir, 'settings.json')
  const apiKey = 'sk-ipc-secret'
  const saved = await invoke('settings.update', {
    theme: 'dark',
    providers: { deepseek: { apiKey, model: 'demo' } },
  })
  expect(saved).toMatchObject({
    ok: true,
    data: {
      theme: 'dark',
      providers: { deepseek: { model: 'demo', hasApiKey: true } },
    },
  })
  if (!saved.ok) throw new Error('expected settings update to succeed')
  expect('apiKey' in saved.data.providers.deepseek).toBe(false)
  expect(applyTheme).toHaveBeenCalledWith('dark')
  const disk = await readFile(file, 'utf8')
  expect(disk).not.toContain(apiKey)
  expect(disk).not.toContain('"apiKey"')
  const encrypted = await storage.getProviderSecret('deepseek')
  expect(encrypted).toBeInstanceOf(Buffer)
  expect(encrypted!.toString('utf8')).not.toContain(apiKey)

  const before = await invoke('settings.get')
  const diskBefore = await readFile(file, 'utf8')
  for (const badKey of ['', '  ']) {
    expect(
      await invoke('settings.update', {
        theme: 'light',
        providers: { deepseek: { apiKey: badKey, model: 'changed' } },
      }),
    ).toEqual({
      ok: false,
      error: { code: 'INVALID_INPUT', message: 'API key cannot be empty' },
    })
  }
  expect(await invoke('settings.get')).toEqual(before)
  expect(await readFile(file, 'utf8')).toBe(diskBefore)
  expect(applyTheme).not.toHaveBeenCalledWith('light')

  const locked = await host({ cipher: fakeCipher(false) })
  expect(
    await locked.invoke('settings.update', {
      theme: 'dark',
      providers: { deepseek: { apiKey: 'sk-blocked', model: 'demo' } },
    }),
  ).toMatchObject({ ok: false, error: { code: 'STORAGE_ERROR' } })
  expect(locked.applyTheme).not.toHaveBeenCalled()
  await expect(readFile(join(locked.dir, 'settings.json'))).rejects.toMatchObject({
    code: 'ENOENT',
  })
  expect(await locked.storage.hasProviderSecret('deepseek')).toBe(false)

  const cleared = await invoke('settings.update', { providers: { deepseek: { apiKey: null } } })
  expect(cleared.data.providers.deepseek.hasApiKey).toBe(false)
  expect(await storage.hasProviderSecret('deepseek')).toBe(false)
  const savedJson = JSON.parse(await readFile(file, 'utf8'))
  savedJson.providers.deepseek.hasApiKey = true
  await writeFile(file, JSON.stringify(savedJson))
  const restored = await openSettings(dir, undefined, {
    cipher: fakeCipher(true),
    secrets: createStorageSecretStore(storage),
  })
  expect((await restored.get()).providers.deepseek.hasApiKey).toBe(false)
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

it('updates progress, links highlights and cards, and respects cascade deletion', async () => {
  const { invoke, dir, choosePdfFile } = await host()
  const space = (await invoke('spaces.create', { name: '数学', category: 'course' })).data
  const pdfPath = join(dir, 'lecture.pdf')
  await writeFile(pdfPath, makePdf(3))
  const imported = await invoke('documents.importPdf', { spaceId: space.id, filePath: pdfPath })
  expect(imported).toMatchObject({ ok: true, data: { duplicated: false } })
  if (!imported.ok || !imported.data) throw new Error('expected import to succeed')
  const doc = imported.data.document

  choosePdfFile.mockResolvedValueOnce(pdfPath)
  const duplicate = await invoke('documents.importPdf', { spaceId: space.id })
  expect(duplicate).toMatchObject({
    ok: true,
    data: { duplicated: true, document: { id: doc.id } },
  })
  expect(choosePdfFile).toHaveBeenCalledOnce()

  expect(
    (await invoke('documents.updateProgress', { documentId: doc.id, lastReadPage: 2 })).data
      .lastReadPage,
  ).toBe(2)
  const anchor = { documentId: doc.id, page: 2, exactQuote: '示例' }
  const highlight = (await invoke('highlights.create', { anchor, color: 'green' })).data
  const card = (
    await invoke('cards.create', {
      title: '向量',
      body: '示例',
      tags: ['数学'],
      source: {
        documentId: doc.id,
        documentTitle: doc.title,
        page: 2,
        highlightId: highlight.id,
      },
    })
  ).data
  await invoke('highlights.update', { highlightId: highlight.id, linkedCardId: card.id })
  expect(
    (await invoke('cards.search', { query: '向量', tag: '数学', documentId: doc.id })).data,
  ).toEqual([{ card, snippet: expect.any(String) }])
  expect((await invoke('spaces.delete', { spaceId: space.id })).error).toMatchObject({
    code: 'CONFLICT',
  })
  await invoke('spaces.delete', { spaceId: space.id, cascadeDocuments: true })
  expect((await invoke('highlights.listByDocument', { documentId: doc.id })).data).toEqual([])
  expect((await invoke('cards.list', {})).data[0]!.source).toBeUndefined()
})

it('cancels only the matching session and emits a single terminal CANCELLED event', async () => {
  const { invoke, send } = await host()
  vi.useFakeTimers()
  const ids = { sessionId: 'course', turnId: 'turn' }
  await invoke('agent.startTurn', {
    ...ids,
    role: 'tutor',
    prompt: '解释',
    documentId: 'course',
    currentPage: 1,
  })
  await invoke('agent.cancelTurn', { ...ids, sessionId: 'other' })
  await vi.advanceTimersByTimeAsync(25)
  expect(send.mock.calls.some(([, payload]) => payload.event.type === 'delta.text')).toBe(true)
  expect(await invoke('agent.cancelTurn', ids)).toMatchObject({ data: { cancelled: true } })
  const delivered = send.mock.calls.map(([, payload]) => payload.event)
  const terminals = delivered.filter(
    (event) => event.type === 'turn.error' || event.type === 'turn.completed',
  )
  expect(terminals).toHaveLength(1)
  expect(terminals[0]).toMatchObject({
    type: 'turn.error',
    turnId: ids.turnId,
    code: 'CANCELLED',
  })
  expect(delivered.at(-1)).toMatchObject({ type: 'turn.error', code: 'CANCELLED' })
  await vi.advanceTimersByTimeAsync(500)
  expect(
    send.mock.calls.filter(([, payload]) => payload.event.type === 'turn.error'),
  ).toHaveLength(1)
})

it('rejects invalid arguments on every channel without mutating collections or starting turns', async () => {
  const { invoke, raw, send, applyTheme, dir } = await host()
  const space = (await invoke('spaces.create', { name: 'seed', category: 'course' })).data
  const pdfPath = join(dir, 'seed.pdf')
  await writeFile(pdfPath, makePdf(2))
  const imported = await invoke('documents.importPdf', { spaceId: space.id, filePath: pdfPath })
  if (!imported.ok || !imported.data) throw new Error('expected seed import to succeed')
  const doc = imported.data.document
  const anchor = { documentId: doc.id, exactQuote: 'example', page: 1 }
  const card = (await invoke('cards.create', { title: 'keep', body: 'text' })).data
  const highlight = (await invoke('highlights.create', { anchor, color: 'green' })).data
  async function snapshot() {
    return JSON.stringify(
      await Promise.all([
        invoke('spaces.list'),
        invoke('documents.list', {}),
        invoke('highlights.listByDocument', { documentId: doc.id }),
        invoke('cards.list', {}),
        invoke('settings.get'),
      ]),
    )
  }
  const before = await snapshot()
  const bad: [string, ...unknown[]][] = [
    ['spaces.list', {}],
    ['spaces.organizer', {}],
    ['spaces.organize', { action: 'visit', spaceId: '' }],
    ['spaces.create', { name: 'new', category: 'bad' }],
    ['spaces.delete', { spaceId: 'math', cascadeDocuments: 'false' }],
    ['spaces.delete', { id: 'math', cascadeDocuments: 'false' }],
    ['documents.list'],
    ['documents.list', new Date()],
    ['documents.list', {}, {}],
    ['documents.importPdf', { spaceId: space.id, tags: ['valid', 123] }],
    ['documents.updateProgress', { documentId: doc.id, lastReadPage: 49 }],
    ['documents.updateProgress', { documentId: doc.id, lastReadPage: 1.5 }],
    ['documents.delete', { documentId: null }],
    ['highlights.listByDocument', []],
    ['highlights.create', { anchor: { documentId: doc.id, page: 1 }, color: 'green' }],
    ['highlights.create', { anchor: { ...anchor, exactQuote: 'x' }, color: 'blue' }],
    [
      'highlights.create',
      { anchor: { ...anchor, startOffset: 2, endOffset: 1 }, color: 'green' },
    ],
    ['highlights.update', { highlightId: highlight.id, note: 'change', color: 'blue' }],
    ['highlights.delete', { highlightId: 5 }],
    ['cards.list', { tag: 42 }],
    ['cards.get', { cardId: '' }],
    ['portfolio.list', { offset: -1 }],
    ['portfolio.get', { recordId: '', id: 'x' }],
    ['portfolio.materials', { kind: 'link', query: '' }],
    ['portfolio.save', { title: '缺少材料字段' }],
    ['portfolio.delete', { id: 'x' }],
    ['portfolio.impact', { kind: 'pdf', id: '' }],
    ['cards.timeline', { limit: 101 }],
    ['cards.home', { day: '2026-02-29' }],
    ['cards.calendar', { from: '2026-01-01' }],
    ['cards.create', { title: 'x', body: '', event: { completedAt: 'tomorrow' } }],
    ['cards.search', { query: 'keep', limit: -1 }],
    ['cards.create', { title: 'bad', body: 'text', relatedCardIds: 1 }],
    ['cards.create', { title: 'bad', body: 'text', relatedCardIds: ['id', 1] }],
    [
      'cards.update',
      {
        cardId: card.id,
        title: 'change',
        source: { documentId: doc.id, documentTitle: doc.title, page: 0 },
      },
    ],
    ['cards.delete', { cardId: card.id, extra: true }],
    ['agent.startTurn', { sessionId: 's', turnId: 't', prompt: 'test' }],
    ['agent.startTurn', { sessionId: 's', turnId: 't', prompt: 'test', role: 'invalid' }],
    [
      'agent.startTurn',
      { sessionId: 's', turnId: 't', role: 'tutor', prompt: 'test', documentId: '' },
    ],
    [
      'agent.startTurn',
      { sessionId: 's', turnId: 't', role: 'tutor', prompt: 'test', documentId: '  ' },
    ],
    [
      'agent.startTurn',
      { sessionId: 's', turnId: 't', role: 'tutor', prompt: 'test', currentPage: 0 },
    ],
    [
      'agent.startTurn',
      { sessionId: 's', turnId: 't', role: 'tutor', prompt: 'test', currentPage: 1.5 },
    ],
    [
      'agent.startTurn',
      {
        sessionId: 's',
        turnId: 't',
        role: 'tutor',
        prompt: 'test',
        documentId: 'doc-b',
        selection: { documentId: 'doc-a', page: 1, exactQuote: 'quote' },
      },
    ],
    ['agent.cancelTurn', {}],
    ['agent.cancelTurn', { sessionId: 's', turnId: 't', clearSession: 'yes' }],
    ['settings.get', null],
    ['settings.get', undefined, 'extra'],
    ['settings.update', { theme: 'unknown' }],
    ['settings.update', { activeProvider: 'unknown' }],
    ['settings.update', { providers: { unknown: {} } }],
    ['settings.update', { theme: 'light', providers: { deepseek: { apiKey: 1 } } }],
  ]
  expect(new Set(bad.map(([channel]) => channel)).size).toBe(Object.keys(IPC_INVOKE_CHANNELS).length)
  for (const [channel, ...args] of bad) {
    expect(await raw(channel, ...args), channel).toMatchObject({
      ok: false,
      error: { code: 'INVALID_INPUT' },
    })
  }
  for (const cascadeDocuments of [undefined, false]) {
    expect(
      await invoke('spaces.delete', { spaceId: space.id, cascadeDocuments }),
    ).toMatchObject({ error: { code: 'CONFLICT' } })
  }
  expect(await snapshot()).toBe(before)
  expect(send).not.toHaveBeenCalled()
  expect(applyTheme).not.toHaveBeenCalled()
  expect(await invoke('cards.delete', { cardId: card.id })).toMatchObject({ ok: true })
})

it.each([
  ['invalid-page', 3, 'INVALID_INPUT'],
  ['missing', 1, 'NOT_FOUND'],
] as const)(
  'rejects a reference to %s page %i before card or turn changes',
  async (kind, page, code) => {
    const { invoke, send, original, dir } = await host()
    const space = (await invoke('spaces.create', { name: 'seed', category: 'course' })).data
    const pdfPath = join(dir, 'seed.pdf')
    await writeFile(pdfPath, makePdf(2))
    const imported = await invoke('documents.importPdf', { spaceId: space.id, filePath: pdfPath })
    if (!imported.ok || !imported.data) throw new Error('expected seed import to succeed')
    const doc = imported.data.document
    const lastPage = { documentId: doc.id, page: 2 }
    const created = await invoke('cards.create', {
      title: 'original',
      body: 'text',
      source: { ...lastPage, documentTitle: doc.title },
    })
    expect(created.ok).toBe(true)
    if (!created.ok) throw new Error('expected card creation to succeed')
    const before = structuredClone(await invoke('cards.list', {}))
    const documentId = kind === 'missing' ? 'missing' : doc.id
    const patch = {
      title: 'changed',
      body: 'new',
      source: { documentId, documentTitle: doc.title, page },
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
  const { original, replaceWindow, invoke, send } = await host()
  vi.useFakeTimers()
  const turn = {
    sessionId: 's',
    turnId: 'a',
    role: 'tutor',
    prompt: 'test',
    documentId: 'doc-session',
  } as const
  await invoke('agent.startTurn', turn)
  await invoke('agent.startTurn', { ...turn, turnId: 'b' })
  await Promise.resolve()
  await Promise.resolve()
  expect(vi.getTimerCount()).toBeGreaterThan(0)
  const replacement = replaceWindow()
  const originalSends = send.mock.calls.length
  original.isDestroyed.mockReturnValue(true)
  original.emit('destroyed')
  expect(vi.getTimerCount()).toBe(0)
  await vi.advanceTimersByTimeAsync(1000)
  expect(send).toHaveBeenCalledTimes(originalSends)
  expect(replacement.send).not.toHaveBeenCalled()
  await invoke('agent.startTurn', turn)
  await vi.runAllTimersAsync()
  expect(replacement.send).toHaveBeenCalled()
  expect(
    replacement.send.mock.calls.filter(([, payload]) => payload.event.type === 'turn.completed'),
  ).toHaveLength(1)
  expect(replacement.send.mock.calls.at(-1)![1].event.type).toBe('turn.completed')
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

it('cancels active turns for every document deleted by a cascading space delete', async () => {
  const { invoke, send, dir } = await host()
  const space = (await invoke('spaces.create', { name: '级联', category: 'course' })).data
  const pdfA = join(dir, 'cascade-a.pdf')
  const pdfB = join(dir, 'cascade-b.pdf')
  await writeFile(pdfA, makePdf(2))
  await writeFile(pdfB, Buffer.concat([makePdf(2), Buffer.from('%%DIFFERENT\n')]))
  const docA = (await invoke('documents.importPdf', { spaceId: space.id, filePath: pdfA })).data
    .document
  const docB = (await invoke('documents.importPdf', { spaceId: space.id, filePath: pdfB })).data
    .document
  vi.useFakeTimers()
  const turns = [
    { sessionId: docA.id, turnId: 'turn-a', documentId: docA.id },
    { sessionId: docB.id, turnId: 'turn-b', documentId: docB.id },
  ]
  for (const turn of turns) {
    expect(
      await invoke('agent.startTurn', {
        sessionId: turn.sessionId,
        turnId: turn.turnId,
        role: 'tutor',
        prompt: '解释',
        selection: { documentId: turn.documentId, page: 1, exactQuote: '原文' },
      }),
    ).toMatchObject({ ok: true })
  }
  send.mockClear()
  const deleted = await invoke('spaces.delete', { spaceId: space.id, cascadeDocuments: true })
  expect(deleted).toEqual({ ok: true, data: { deletedId: space.id } })
  const terminal = send.mock.calls
    .map(([, payload]) => payload.event)
    .filter((event) => event.type === 'turn.error')
  expect(terminal.map((event) => event.turnId).sort()).toEqual(['turn-a', 'turn-b'])
  expect(terminal.every((event) => event.code === 'CANCELLED')).toBe(true)
  const emitted = send.mock.calls.length
  vi.runAllTimers()
  expect(send.mock.calls.length).toBe(emitted)
  expect((await invoke('documents.list', {})).data).toEqual([])
})

it('reads active provider route and decrypted key atomically within the settings queue', async () => {
  const { settings } = await host()
  await settings.update({
    activeProvider: 'deepseek',
    providers: {
      deepseek: { apiKey: 'sk-old-key', baseUrl: 'http://old.example/v1', model: 'old-model' },
    },
  })
  const accessBeforeUpdate = settings.getActiveProviderAccess()
  const update = settings.update({
    activeProvider: 'openai-compatible',
    providers: {
      deepseek: { apiKey: 'sk-new-key', baseUrl: 'http://new.example/v1', model: 'new-model' },
      'openai-compatible': {
        apiKey: 'sk-openai-key',
        baseUrl: 'http://openai.example/v1',
        model: 'openai-model',
      },
    },
  })
  const [before] = await Promise.all([accessBeforeUpdate, update])
  expect(before).toMatchObject({
    activeProvider: 'deepseek',
    config: { baseUrl: 'http://old.example/v1', model: 'old-model', hasApiKey: true },
    apiKey: 'sk-old-key',
  })
  const accessAfterUpdate = await settings.getActiveProviderAccess()
  expect(accessAfterUpdate).toMatchObject({
    activeProvider: 'openai-compatible',
    config: { baseUrl: 'http://openai.example/v1', model: 'openai-model', hasApiKey: true },
    apiKey: 'sk-openai-key',
  })
  const nextUpdate = settings.update({ activeProvider: 'fake-agent' })
  const accessAfterNextUpdate = settings.getActiveProviderAccess()
  await nextUpdate
  const fakeAccess = await accessAfterNextUpdate
  expect(fakeAccess.activeProvider).toBe('fake-agent')
  expect(fakeAccess.apiKey).toBeUndefined()
  expect('apiKey' in fakeAccess).toBe(false)
})

it('rejects mismatched documentId/selection.documentId and accepts matching pairs', async () => {
  const { invoke, send, dir } = await host()
  const space = (await invoke('spaces.create', { name: '校验', category: 'course' })).data
  const pdfPath = join(dir, 'pair.pdf')
  await writeFile(pdfPath, makePdf(2))
  const doc = (await invoke('documents.importPdf', { spaceId: space.id, filePath: pdfPath })).data
    .document
  const selection = { documentId: doc.id, page: 1, exactQuote: '原文' }
  expect(
    await invoke('agent.startTurn', {
      sessionId: doc.id,
      turnId: 'bad-pair',
      role: 'tutor',
      prompt: '解释',
      documentId: 'other-doc',
      selection,
    }),
  ).toEqual({
    ok: false,
    error: { code: 'INVALID_INPUT', message: 'Invalid request' },
  })
  expect(send).not.toHaveBeenCalled()
  vi.useFakeTimers()
  expect(
    await invoke('agent.startTurn', {
      sessionId: doc.id,
      turnId: 'good-pair',
      role: 'tutor',
      prompt: '解释',
      documentId: doc.id,
      selection,
    }),
  ).toMatchObject({ ok: true, data: { sessionId: doc.id, turnId: 'good-pair' } })
  vi.runAllTimers()
})
