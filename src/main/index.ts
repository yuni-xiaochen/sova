import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  nativeTheme,
  protocol,
  safeStorage,
  session,
} from 'electron'
import type { OpenDialogOptions } from 'electron'
import type { ThemeMode } from '../shared/ipc.ts'
import { createAgentHost, type AgentHost } from '../agent-host/host.ts'
import { registerIpc } from './ipc/index.ts'
import type { Settings } from './ipc/settings.ts'
import { openSettings } from './ipc/settings.ts'
import { createPdfHandler, SOVA_PDF_PRIVILEGES, SOVA_PDF_SCHEME } from './pdf-protocol.ts'
import { installMenu } from './menu.ts'
import { developmentEntry } from './renderer-url.ts'
import { createStorageClient } from './storage/client.ts'
import { createElectronSecretCipher, createStorageSecretStore } from './storage/secrets.ts'

protocol.registerSchemesAsPrivileged([{ scheme: SOVA_PDF_SCHEME, privileges: SOVA_PDF_PRIVILEGES }])

let win: BrowserWindow | undefined
let quitStarted = false

function backgroundColor() {
  return nativeTheme.shouldUseDarkColors ? __SOVA_BG_SIDEBAR_DARK__ : __SOVA_BG_SIDEBAR_LIGHT__
}

function refreshBackground() {
  if (win && !win.isDestroyed()) win.setBackgroundColor(backgroundColor())
}

function applyTheme(theme: ThemeMode) {
  nativeTheme.themeSource = theme
  refreshBackground()
  if (win && !win.isDestroyed() && !win.webContents.isDestroyed()) {
    win.webContents.send('sova:menu-theme')
  }
}

function openWindow() {
  const devUrl = import.meta.env.DEV && !app.isPackaged && process.env.ELECTRON_RENDERER_URL
  let entry: URL
  try {
    entry = devUrl
      ? developmentEntry(devUrl)
      : pathToFileURL(join(import.meta.dirname, '../renderer/index.html'))
  } catch {
    dialog.showErrorBox('sova', '开发服务器地址无效')
    app.quit()
    return
  }
  const initial = nativeTheme.shouldUseDarkColors ? 'dark' : 'light'
  const icon = join(import.meta.dirname, process.platform === 'win32' ? 'icon.ico' : 'icon.png')
  if (process.platform === 'darwin') app.dock?.setIcon(icon)
  const window = new BrowserWindow({
    icon,
    width: 1360,
    height: 880,
    minWidth: 900,
    minHeight: 560,
    show: false,
    autoHideMenuBar: true,
    backgroundColor: backgroundColor(),
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      preload: join(import.meta.dirname, '../preload/index.cjs'),
      additionalArguments: ['--sova-initial-theme=' + initial],
    },
  })
  win = window
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  window.webContents.on('will-navigate', (event, url) => {
    if (url !== entry.href) event.preventDefault()
  })
  window.once('ready-to-show', () => window.show())
  window.once('closed', () => {
    win = undefined
  })
  void window.loadURL(entry.href).catch(() => {
    dialog.showErrorBox('sova', '无法加载工作台')
    app.quit()
  })
}

async function choosePdfFile() {
  const options: OpenDialogOptions = {
    properties: ['openFile'],
    filters: [{ name: 'PDF', extensions: ['pdf'] }],
  }
  const parent = win && !win.isDestroyed() ? win : undefined
  const result = parent
    ? await dialog.showOpenDialog(parent, options)
    : await dialog.showOpenDialog(options)
  if (result.canceled) return null
  return result.filePaths[0] ?? null
}

function waitForDrain(drain: Promise<void>) {
  return Promise.race([
    drain,
    new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 3000)
      timer.unref?.()
    }),
  ])
}

function manageQuit(
  storage: ReturnType<typeof createStorageClient>,
  getSettings: () => Settings | undefined,
  getAgentHost?: () => AgentHost | undefined,
  disposeAgentIpc?: () => void,
) {
  let closed = false
  let closing: Promise<void> | undefined
  function beginClose() {
    closing ??= (async () => {
      try {
        // Close IPC entry first and abort validating/streaming turn controllers.
        disposeAgentIpc?.()
      } catch {
        // Agent IPC teardown must not block quit.
      }
      try {
        getAgentHost?.()?.dispose()
      } catch {
        // Agent host teardown must not block quit.
      }
      try {
        const settings = getSettings()
        if (settings) await waitForDrain(settings.drain())
      } catch {
        // Continue closing storage even when settings draining fails.
      }
      try {
        await storage.close()
      } catch {
        // Quit must remain bounded even when storage teardown fails.
      }
    })()
    return closing
  }
  function finishQuit() {
    void beginClose().finally(() => {
      if (closed) return
      closed = true
      app.quit()
    })
  }
  app.on('before-quit', (event) => {
    quitStarted = true
    if (closed) return
    event.preventDefault()
    if (!closing) finishQuit()
  })
  app.on('will-quit', (event) => {
    quitStarted = true
    if (closed) return
    event.preventDefault()
    if (!closing) finishQuit()
  })
}

async function start() {
  if (quitStarted) return
  if (process.platform === 'win32') app.setAppUserModelId?.('app.sova.desktop')
  const userData = app.getPath('userData')
  const storage = createStorageClient({ dbPath: join(userData, 'sova.db') })
  const dev = import.meta.env.DEV && !app.isPackaged && process.env.ELECTRON_RENDERER_URL
  session.defaultSession.protocol.handle(
    SOVA_PDF_SCHEME,
    createPdfHandler(storage, dev ? developmentEntry(dev).origin : undefined),
  )
  let activeSettings: Settings | undefined
  let agentHost: AgentHost | undefined
  let disposeAgentIpc: (() => void) | undefined
  manageQuit(
    storage,
    () => activeSettings,
    () => agentHost,
    () => disposeAgentIpc?.(),
  )
  const cipher = createElectronSecretCipher(safeStorage)
  const settings = await openSettings(userData, applyTheme, {
    cipher,
    secrets: createStorageSecretStore(storage),
  })
  // Quit may have completed while settings initialization was in flight; do not
  // create providers, register IPC handlers, or open a window after teardown.
  if (quitStarted) return
  activeSettings = settings
  agentHost = createAgentHost({ storage, settings })
  applyTheme(settings.getTheme())
  nativeTheme.on('updated', refreshBackground)
  const ipcLifecycle = registerIpc(
    ipcMain,
    settings,
    () => win?.webContents,
    storage,
    choosePdfFile,
    agentHost,
  )
  disposeAgentIpc = ipcLifecycle.dispose
  if (quitStarted) {
    disposeAgentIpc()
    agentHost.dispose()
    return
  }
  installMenu(async (theme) => {
    try {
      await settings.update({ theme })
    } catch {
      dialog.showErrorBox('sova', '无法保存主题设置')
    }
  })
  openWindow()
  app.on('activate', () => {
    if (!win && !quitStarted) openWindow()
  })
}

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', () => {
    if (win?.isMinimized()) win.restore()
    win?.focus()
  })
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
  })
  void app
    .whenReady()
    .then(start)
    .catch(() => {
      if (quitStarted) return
      dialog.showErrorBox('sova', '应用启动失败，请稍后重试')
      app.quit()
    })
}
