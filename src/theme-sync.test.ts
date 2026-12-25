// @vitest-environment jsdom
import { EventEmitter } from 'node:events'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import type { SovaIpcApi, ThemeMode } from './shared/ipc.ts'
import { changeTheme, useShell, watchTheme } from './renderer/src/features/shell/store.ts'

function gate() {
  let release!: () => void
  const waiting = new Promise<void>((resolve) => {
    release = resolve
  })
  return { waiting, release }
}

it('converges through the real main, preload and store when a menu notification races a page write', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sova-sync-'))
  const events = new EventEmitter()
  const nativeTheme = Object.assign(new EventEmitter(), { themeSource: 'system' })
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
  let reads = 0
  let writes = 0

  vi.stubGlobal('__SOVA_BG_SIDEBAR_LIGHT__', 'light')
  vi.stubGlobal('__SOVA_BG_SIDEBAR_DARK__', 'dark')
  vi.stubGlobal('matchMedia', () => Object.assign(new EventTarget(), { matches: false }))
  vi.doMock('./main/menu.ts', () => ({
    installMenu: (click: typeof selectTheme) => {
      selectTheme = click
    },
  }))
  vi.doMock('node:fs/promises', async (original) => {
    const fs = await original<typeof import('node:fs/promises')>()
    return {
      ...fs,
      rename: async (...args: Parameters<typeof fs.rename>) => {
        await menuWrite.waiting
        return fs.rename(...args)
      },
    }
  })
  vi.doMock('electron', () => ({
    app: Object.assign(new EventEmitter(), {
      requestSingleInstanceLock: () => true,
      whenReady: async () => {},
      getPath: () => dir,
      isPackaged: true,
    }),
    nativeTheme,
    dialog: { showErrorBox: vi.fn() },
    BrowserWindow: class extends EventEmitter {
      webContents = sender
      isDestroyed = () => false
      setBackgroundColor = vi.fn()
      loadURL = async () => {}
    },
    ipcMain: { handle: ipc.set.bind(ipc) },
    ipcRenderer: {
      on: events.on.bind(events),
      async invoke(channel: string, ...args: unknown[]) {
        if (channel === 'settings.get') reads++
        if (channel === 'settings.update') writes++
        const result = await ipc.get(channel)!({ sender, senderFrame: sender.mainFrame }, ...args)
        if (channel === 'settings.update') await response.waiting
        return result
      },
    },
    contextBridge: {
      exposeInMainWorld: (name: string, api: SovaIpcApi) => vi.stubGlobal(name, api),
    },
  }))

  let stop: (() => void) | undefined
  try {
    await import('./preload/index.ts')
    await import('./main/index.ts')
    await vi.waitFor(() => expect(selectTheme).toBeTypeOf('function'))
    stop = watchTheme()
    await vi.waitFor(() => expect(document.documentElement.dataset.theme).toBe('light'))

    const menu = selectTheme('light')
    const page = changeTheme('dark')
    await vi.waitFor(() => expect(writes).toBe(1))
    menuWrite.release()
    await menu
    expect(sender.send).toHaveBeenCalledWith('sova:menu-theme')
    expect(reads).toBe(1)
    response.release()
    await page
    await vi.waitFor(() => expect(reads).toBe(2))

    async function consistent(theme: ThemeMode) {
      await vi.waitFor(() => {
        expect(nativeTheme.themeSource).toBe(theme)
        expect(useShell.getState().theme).toBe(theme)
        expect(useShell.getState().resolvedTheme).toBe(theme)
        expect(document.documentElement.dataset.theme).toBe(theme)
      })
      expect(JSON.parse(await readFile(join(dir, 'settings.json'), 'utf8')).theme).toBe(theme)
    }
    await consistent('dark')
    await selectTheme('light')
    await consistent('light')
  } finally {
    menuWrite.release()
    response.release()
    stop?.()
    vi.unstubAllGlobals()
    vi.doUnmock('electron')
    vi.doUnmock('./main/menu.ts')
    vi.doUnmock('node:fs/promises')
    await rm(dir, { recursive: true, force: true })
  }
})
