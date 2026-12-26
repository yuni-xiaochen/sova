import { EventEmitter } from 'node:events'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { openSettings } from './main/ipc/settings.ts'
import type { SovaIpcApi, ThemeMode } from './shared/ipc.ts'

// Keep Node's filesystem module under Vitest control and give the renderer a real DOM.
const { JSDOM } = await vi.importActual<{
  JSDOM: new () => { window: Window & typeof globalThis }
}>('jsdom')

const io = vi.hoisted(() => ({ read: vi.fn(), rename: vi.fn() }))
vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof import('node:fs/promises')>()
  return {
    ...fs,
    readFile: io.read.mockImplementation(fs.readFile),
    rename: io.rename.mockImplementation(fs.rename),
  }
})

function gate() {
  let release!: () => void
  const waiting = new Promise<void>((resolve) => {
    release = resolve
  })
  return { waiting, release }
}

async function startDesktop(recoverDark = false) {
  vi.resetModules()
  const { window } = new JSDOM()
  vi.stubGlobal('window', window)
  vi.stubGlobal('document', window.document)
  vi.stubGlobal('Event', window.Event)
  const { changeTheme, useShell, watchTheme } =
    await import('./renderer/src/features/shell/store.ts')
  const { read, rename } = io
  const dir = await mkdtemp(join(tmpdir(), 'sova-sync-'))
  const file = join(dir, 'settings.json')
  const events = new EventEmitter()
  const nativeTheme = new (class extends EventEmitter {
    themeSource: ThemeMode = 'system'
    get shouldUseDarkColors() {
      return this.themeSource === 'dark'
    }
  })()
  const setBackgroundColor = vi.fn()
  const sender = Object.assign(new EventEmitter(), {
    mainFrame: {},
    isDestroyed: () => false,
    setWindowOpenHandler: vi.fn(),
    send: vi.fn((channel: string) => events.emit(channel)),
  })
  const ipc = new Map<string, (...args: unknown[]) => Promise<unknown>>()
  const menuWrite = gate()
  const response = gate()
  let selectTheme!: (theme: ThemeMode) => Promise<void>
  const calls = { reads: 0, writes: 0, lastUpdate: undefined as unknown }
  let stop: (() => void) | undefined
  onTestFinished(async () => {
    menuWrite.release()
    response.release()
    stop?.()
    window.close()
    vi.unstubAllGlobals()
    vi.doUnmock('electron')
    vi.doUnmock('./main/menu.ts')
    vi.doUnmock('./main/storage/client.ts')
    read.mockClear()
    rename.mockClear()
    await rm(dir, { recursive: true, force: true })
  })

  if (recoverDark) {
    await (await openSettings(dir)).update({ theme: 'dark' })
    read.mockClear()
    // Settings stay unreadable through the initial startup read and the follow-up read triggered
    // by the watchTheme settings.get() recovery attempt.
    read.mockRejectedValueOnce(Object.assign(new Error('denied'), { code: 'EACCES' }))
    read.mockRejectedValueOnce(Object.assign(new Error('denied'), { code: 'EACCES' }))
    menuWrite.release()
    response.release()
  } else {
    const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
    rename.mockImplementationOnce(async (...args: Parameters<typeof actual.rename>) => {
      await menuWrite.waiting
      return actual.rename(...args)
    })
  }
  vi.stubGlobal('__SOVA_BG_SIDEBAR_LIGHT__', 'light')
  vi.stubGlobal('__SOVA_BG_SIDEBAR_DARK__', 'dark')
  Object.assign(window, { matchMedia: () => Object.assign(new EventTarget(), { matches: false }) })
  vi.doMock('./main/menu.ts', () => ({
    installMenu: (click: typeof selectTheme) => {
      selectTheme = click
    },
  }))
  vi.doMock('./main/storage/client.ts', () => ({
    createStorageClient: () => ({
      listProviderSecrets: async () => [],
      hasProviderSecret: async () => false,
      getProviderSecret: async () => undefined,
      setProviderSecret: async () => {},
      deleteProviderSecret: async () => {},
      stageSecretCommit: async () => {},
      abortPendingSecretCommit: async () => {},
      hasPendingSecretCommit: async () => false,
      finalizePendingSecretCommit: async () => true,
      reconcilePendingSecrets: async () => false,
      close: async () => {},
    }),
  }))
  vi.doMock('electron', () => ({
    app: Object.assign(new EventEmitter(), {
      requestSingleInstanceLock: () => true,
      whenReady: async () => {},
      getPath: () => dir,
      isPackaged: true,
      quit: vi.fn(),
    }),
    safeStorage: {
      isEncryptionAvailable: () => true,
      encryptString: (text: string) => Buffer.from(text, 'utf8'),
      decryptString: (encrypted: Buffer) => Buffer.from(encrypted).toString('utf8'),
    },
    nativeTheme,
    dialog: { showErrorBox: vi.fn(), showOpenDialog: vi.fn() },
    protocol: { registerSchemesAsPrivileged: vi.fn() },
    session: { defaultSession: { protocol: { handle: vi.fn() } } },
    BrowserWindow: class extends EventEmitter {
      webContents = sender
      isDestroyed = () => false
      setBackgroundColor = setBackgroundColor
      loadURL = async () => {}
    },
    ipcMain: { handle: ipc.set.bind(ipc) },
    ipcRenderer: {
      on: events.on.bind(events),
      async invoke(channel: string, ...args: unknown[]) {
        if (channel === 'settings.get') calls.reads++
        if (channel === 'settings.update') calls.writes++
        const result = await ipc.get(channel)!({ sender, senderFrame: sender.mainFrame }, ...args)
        if (channel === 'settings.update') {
          calls.lastUpdate = result
          await response.waiting
        }
        return result
      },
    },
    contextBridge: {
      exposeInMainWorld: (name: string, api: SovaIpcApi) => Object.assign(window, { [name]: api }),
    },
  }))

  await import('./preload/index.ts')
  await import('./main/index.ts')
  await vi.waitFor(() => expect(selectTheme).toBeTypeOf('function'))
  expect(read).toHaveBeenCalledExactlyOnceWith(file, 'utf8')
  if (recoverDark) {
    await expect(read.mock.results[0].value).rejects.toMatchObject({ code: 'EACCES' })
  }
  stop = watchTheme()
  await vi.waitFor(() => expect(document.documentElement.dataset.theme).toBe('light'))
  expect(useShell.getState().theme).toBe('system')
  expect(nativeTheme.themeSource).toBe('system')

  async function consistent(theme: 'light' | 'dark') {
    await vi.waitFor(() => {
      expect(nativeTheme.themeSource).toBe(theme)
      expect(setBackgroundColor).toHaveBeenLastCalledWith(theme)
      expect(useShell.getState().theme).toBe(theme)
      expect(useShell.getState().resolvedTheme).toBe(theme)
      expect(document.documentElement.dataset.theme).toBe(theme)
    })
    expect(await window.sova.invoke('settings.get')).toMatchObject({ ok: true, data: { theme } })
    expect(JSON.parse(await readFile(file, 'utf8')).theme).toBe(theme)
  }
  return {
    selectTheme,
    menuWrite,
    response,
    sender,
    calls,
    consistent,
    file,
    changeTheme,
    useShell,
  }
}

it('converges through the real main, preload and store when a menu notification races a page write', async () => {
  const { selectTheme, menuWrite, response, sender, calls, consistent, changeTheme } =
    await startDesktop()
  const menu = selectTheme('light')
  const page = changeTheme('dark')
  await vi.waitFor(() => expect(calls.writes).toBe(1))
  menuWrite.release()
  await menu
  expect(sender.send).toHaveBeenCalledWith('sova:menu-theme')
  expect(calls.reads).toBe(1)
  response.release()
  await page
  await vi.waitFor(() => expect(calls.reads).toBe(3))
  await consistent('dark')
  await selectTheme('light')
  await consistent('light')
})

it('publishes the recovered disk theme when only the provider is updated after EACCES', async () => {
  const { consistent, sender, file, useShell } = await startDesktop(true)
  expect(await window.sova.invoke('settings.update', { activeProvider: 'deepseek' })).toMatchObject(
    {
      ok: true,
      data: { activeProvider: 'deepseek', theme: 'dark' },
    },
  )
  await consistent('dark')
  expect(JSON.parse(await readFile(file, 'utf8')).activeProvider).toBe('deepseek')
  expect(sender.send).toHaveBeenCalledExactlyOnceWith('sova:menu-theme')
  expect(useShell.getState().themeError).toBe(false)
})

it('keeps the recovered disk theme and save error when rename fails after EACCES', async () => {
  const { consistent, sender, calls, file, changeTheme, useShell } = await startDesktop(true)
  const before = await readFile(file, 'utf8')
  io.rename.mockRejectedValueOnce(Object.assign(new Error('busy'), { code: 'EBUSY' }))
  await changeTheme('light')
  expect(calls.lastUpdate).toMatchObject({ ok: false, error: { code: 'STORAGE_ERROR' } })
  await consistent('dark')
  expect(await readFile(file, 'utf8')).toBe(before)
  expect(sender.send).toHaveBeenCalledExactlyOnceWith('sova:menu-theme')
  expect(useShell.getState().themeError).toBe(true)

  await changeTheme('light')
  await consistent('light')
  expect(useShell.getState().themeError).toBe(false)
})

it('keeps virtual sidebar rows in normal flow and wraps narrow confirm actions', async () => {
  const css = await readFile('src/renderer/src/styles/library.css', 'utf8')
  expect(css).toContain('@container sidebar (width < 230px)')
  expect(css).toMatch(/\.confirm-actions\s*\{\s*flex-wrap:\s*wrap/)
  expect(css).toMatch(/\.virtual-spacer\s*\{/)
  expect(css).not.toMatch(/\.virtual-(?:row|confirm)[^{]*\{[^}]*position:\s*absolute/s)
})
