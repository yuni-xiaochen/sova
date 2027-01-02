import { EventEmitter } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { IpcMainInvokeEvent, WebContents } from 'electron'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { IPC_INVOKE_CHANNELS } from '../shared/ipc.ts'

const directories: string[] = []

afterEach(async () => {
  vi.doUnmock('electron')
  vi.doUnmock('./storage/client.ts')
  vi.doUnmock('./ipc/settings.ts')
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.resetModules()
  for (const dir of directories.splice(0)) await rm(dir, { recursive: true, force: true })
})

function settingsPayload(theme: 'dark' | 'light' = 'dark') {
  const preset = (id: string, label: string) => ({
    id,
    label,
    baseUrl: '',
    model: '',
    hasApiKey: false,
  })
  return JSON.stringify({
    theme,
    activeProvider: 'fake-agent',
    providers: {
      'openai-compatible': preset('openai-compatible', 'OpenAI 兼容'),
      deepseek: preset('deepseek', 'DeepSeek'),
      'fake-agent': preset('fake-agent', '本地演示'),
    },
    updatedAt: new Date().toISOString(),
  })
}

async function bootMain(options: { healthy?: boolean; failSettings?: boolean; settingsGate?: Promise<void>; onSettingsStart?: () => void } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'sova-startup-'))
  directories.push(dir)
  await writeFile(join(dir, 'settings.json'), settingsPayload('dark'))

  const order: string[] = []
  let capturedSettings: Awaited<
    ReturnType<typeof import('./ipc/settings.ts').openSettings>
  > | null = null

  const storage = {
    healthy: options.healthy ?? true,
    close: vi.fn(async () => {
      order.push('close')
    }),
    requirePage: vi.fn(async () => {}),
    listSpaces: vi.fn(async () => {
      if (!storage.healthy) throw new StorageFailure()
      return []
    }),
    listDocuments: vi.fn(async () => {
      if (!storage.healthy) throw new StorageFailure()
      return []
    }),
    reconcilePendingSecrets: vi.fn(async () => {
      if (!storage.healthy) throw new StorageFailure()
      return false
    }),
    listProviderSecrets: vi.fn(async () => {
      if (!storage.healthy) throw new StorageFailure()
      return []
    }),
    hasProviderSecret: vi.fn(async () => false),
    getProviderSecret: vi.fn(async () => undefined),
    setProviderSecret: vi.fn(async () => {}),
    deleteProviderSecret: vi.fn(async () => {}),
    stageSecretCommit: vi.fn(async () => {}),
    abortPendingSecretCommit: vi.fn(async () => {}),
    hasPendingSecretCommit: vi.fn(async () => false),
    finalizePendingSecretCommit: vi.fn(async () => true),
  }
  class StorageFailure extends Error {
    readonly error = { code: 'STORAGE_ERROR', message: 'Storage operation failed' }
    constructor() {
      super('Storage operation failed')
    }
  }

  const handlers = new Map<string, (...args: unknown[]) => unknown>()
  const windows: {
    options: { backgroundColor: string }
    webContents: EventEmitter & {
      mainFrame: object
      send: ReturnType<typeof vi.fn>
      isDestroyed: () => boolean
      setWindowOpenHandler: ReturnType<typeof vi.fn>
    }
    setBackgroundColor: ReturnType<typeof vi.fn>
    loadURL: ReturnType<typeof vi.fn>
    isDestroyed: () => boolean
  }[] = []
  class FakeWindow extends EventEmitter {
    options: { backgroundColor: string }
    webContents: (typeof windows)[number]['webContents']
    setBackgroundColor = vi.fn()
    loadURL = vi.fn(async () => {})
    isDestroyed = () => false
    constructor(options: { backgroundColor: string }) {
      super()
      this.options = options
      this.webContents = Object.assign(new EventEmitter(), {
        mainFrame: {},
        send: vi.fn(),
        isDestroyed: () => false,
        setWindowOpenHandler: vi.fn(),
      })
      windows.push(this as unknown as (typeof windows)[number])
    }
  }
  const app = Object.assign(new EventEmitter(), {
    requestSingleInstanceLock: () => true,
    whenReady: async () => {},
    getPath: () => dir,
    isPackaged: true,
    quit: vi.fn(),
  })
  class FakeNativeTheme extends EventEmitter {
    themeSource = 'system'
    get shouldUseDarkColors() {
      return this.themeSource === 'dark'
    }
  }
  const nativeTheme = new FakeNativeTheme()
  const dialog = { showErrorBox: vi.fn(), showOpenDialog: vi.fn() }
  const safeStorage = {
    isEncryptionAvailable: () => true,
    encryptString: (text: string) => Buffer.from(text, 'utf8'),
    decryptString: (encrypted: Buffer) => Buffer.from(encrypted).toString('utf8'),
  }

  vi.doMock('./storage/client.ts', async () => {
    const { RequestError } = await import('./ipc/result.ts')
    class RequestStorageFailure extends RequestError {
      constructor() {
        super({ code: 'STORAGE_ERROR', message: 'Storage operation failed' })
      }
    }
    storage.listSpaces.mockImplementation(async () => {
      if (!storage.healthy) throw new RequestStorageFailure()
      return []
    })
    storage.listDocuments.mockImplementation(async () => {
      if (!storage.healthy) throw new RequestStorageFailure()
      return []
    })
    storage.reconcilePendingSecrets.mockImplementation(async () => {
      if (!storage.healthy) throw new RequestStorageFailure()
      return false
    })
    storage.listProviderSecrets.mockImplementation(async () => {
      if (!storage.healthy) throw new RequestStorageFailure()
      return []
    })
    return { createStorageClient: () => storage }
  })
  vi.doMock('./ipc/settings.ts', async () => {
    const actual = await vi.importActual<typeof import('./ipc/settings.ts')>('./ipc/settings.ts')
    return {
      ...actual,
      openSettings: async (...args: Parameters<typeof actual.openSettings>) => {
        options.onSettingsStart?.()
        if (options.settingsGate) await options.settingsGate
        if (options.failSettings) throw new Error('settings init failed')
        const settings = await actual.openSettings(...args)
        capturedSettings = settings
        return settings
      },
    }
  })
  vi.doMock('electron', () => ({
    app,
    nativeTheme,
    dialog,
    safeStorage,
    Menu: { setApplicationMenu: vi.fn(), buildFromTemplate: vi.fn(() => ({})) },
    protocol: { registerSchemesAsPrivileged: vi.fn() },
    session: { defaultSession: { protocol: { handle: vi.fn() } } },
    BrowserWindow: FakeWindow,
    ipcMain: {
      handle: vi.fn((channel: string, fn: (...args: unknown[]) => unknown) => {
        handlers.set(channel, fn)
      }),
    },
  }))
  vi.stubGlobal('__SOVA_BG_SIDEBAR_LIGHT__', 'light')
  vi.stubGlobal('__SOVA_BG_SIDEBAR_DARK__', 'dark')
  await import('./index.ts')

  function raw(channel: string, ...args: unknown[]) {
    const window = windows[0]!
    const sender = window.webContents as unknown as WebContents
    const event = { sender, senderFrame: sender.mainFrame } as IpcMainInvokeEvent
    return handlers.get(channel)!(event, ...args) as Promise<{
      ok: boolean
      data?: unknown
      error?: { code: string }
    }>
  }

  return {
    dir,
    order,
    storage,
    handlers,
    windows,
    app,
    nativeTheme,
    dialog,
    getSettings: () => capturedSettings,
    raw,
    async waitReady() {
      await vi.waitFor(() => {
        expect(windows).toHaveLength(1)
        expect(handlers.size).toBe(Object.keys(IPC_INVOKE_CHANNELS).length)
      })
    },
  }
}

describe('desktop startup resilience and quit draining', () => {
  it('opens the window, applies the disk theme and registers IPC even when storage fails', async () => {
    const boot = await bootMain({ healthy: false })
    await boot.waitReady()
    expect(boot.nativeTheme.themeSource).toBe('dark')
    expect(boot.windows[0]!.options.backgroundColor).toBe('dark')
    expect([...boot.handlers.keys()].sort()).toEqual(Object.values(IPC_INVOKE_CHANNELS).sort())
    expect(await boot.raw('spaces.list')).toMatchObject({
      ok: false,
      error: { code: 'STORAGE_ERROR' },
    })
    expect(await boot.raw('documents.list', {})).toMatchObject({
      ok: false,
      error: { code: 'STORAGE_ERROR' },
    })
    expect(boot.dialog.showErrorBox).not.toHaveBeenCalled()

    boot.storage.healthy = true
    expect(await boot.raw('spaces.list')).toEqual({ ok: true, data: [] })
    expect(await boot.raw('documents.list', {})).toEqual({ ok: true, data: [] })
  })

  it('drains settings before closing storage and quits once under repeated quit events', async () => {
    const boot = await bootMain()
    await boot.waitReady()
    const settings = boot.getSettings()!
    const drain = vi.fn(async () => {
      boot.order.push('drain-start')
      await new Promise((resolve) => setTimeout(resolve, 25))
      boot.order.push('drain-end')
    })
    settings.drain = drain
    boot.storage.close = vi.fn(async () => {
      boot.order.push('close')
    })

    const first = { preventDefault: vi.fn() }
    boot.app.emit('before-quit', first)
    const second = { preventDefault: vi.fn() }
    boot.app.emit('before-quit', second)
    const will = { preventDefault: vi.fn() }
    boot.app.emit('will-quit', will)
    expect(first.preventDefault).toHaveBeenCalledOnce()
    expect(second.preventDefault).toHaveBeenCalledOnce()
    expect(will.preventDefault).toHaveBeenCalledOnce()
    expect(boot.app.quit).not.toHaveBeenCalled()

    await vi.waitFor(() => expect(boot.app.quit).toHaveBeenCalledTimes(1))
    expect(boot.order).toEqual(['drain-start', 'drain-end', 'close'])
    expect(drain).toHaveBeenCalledOnce()

    const afterClosed = { preventDefault: vi.fn() }
    boot.app.emit('before-quit', afterClosed)
    expect(afterClosed.preventDefault).not.toHaveBeenCalled()
    expect(boot.app.quit).toHaveBeenCalledTimes(1)
  })

  it('closes the agent IPC entry and aborts validating turns during quit before storage closes', async () => {
    const boot = await bootMain()
    await boot.waitReady()
    let release!: () => void
    boot.storage.requirePage.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          release = resolve
        }),
    )
    const turn = {
      sessionId: 'doc-1',
      turnId: 'turn-1',
      role: 'tutor',
      prompt: '解释',
      selection: { documentId: 'doc-1', page: 1, exactQuote: '原文' },
    }
    const starting = boot.raw('agent.startTurn', turn)
    await vi.waitFor(() => expect(boot.storage.requirePage).toHaveBeenCalledOnce())
    const event = { preventDefault: vi.fn() }
    boot.app.emit('before-quit', event)
    await vi.waitFor(() => expect(boot.app.quit).toHaveBeenCalledTimes(1))
    expect(boot.order).toEqual(['close'])
    release()
    expect(await starting).toEqual({
      ok: true,
      data: { sessionId: turn.sessionId, turnId: turn.turnId },
    })
    expect(boot.windows[0]!.webContents.send).not.toHaveBeenCalled()
    expect(await boot.raw('agent.startTurn', turn)).toMatchObject({
      ok: false,
      error: { code: 'CANCELLED' },
    })
  })

  it('aborts startup without creating windows or IPC when quit happens during settings init', async () => {
    let release!: () => void
    const settingsGate = new Promise<void>((resolve) => {
      release = resolve
    })
    let markStarted!: () => void
    const started = new Promise<void>((resolve) => {
      markStarted = resolve
    })
    const boot = await bootMain({
      settingsGate,
      onSettingsStart: () => markStarted(),
    })
    await started
    boot.app.emit('before-quit', { preventDefault: vi.fn() })
    await vi.waitFor(() => expect(boot.app.quit).toHaveBeenCalledTimes(1))
    release()
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(boot.windows).toHaveLength(0)
    expect(boot.handlers.size).toBe(0)
    expect(boot.app.quit).toHaveBeenCalledTimes(1)
  })

  it('shows a sanitized error box and quits when startup itself throws', async () => {
    const boot = await bootMain({ failSettings: true })
    await vi.waitFor(() => {
      expect(boot.dialog.showErrorBox).toHaveBeenCalledWith('sova', '应用启动失败，请稍后重试')
      expect(boot.app.quit).toHaveBeenCalledOnce()
    })
    expect(boot.windows).toHaveLength(0)
  })
})
