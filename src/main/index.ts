import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { app, BrowserWindow, dialog, ipcMain, nativeTheme, safeStorage } from 'electron'
import type { OpenDialogOptions } from 'electron'
import type { ThemeMode } from '../shared/ipc.ts'
import { registerIpc } from './ipc/index.ts'
import { openSettings } from './ipc/settings.ts'
import { installMenu } from './menu.ts'
import { developmentEntry } from './renderer-url.ts'
import { createStorageClient } from './storage/client.ts'
import { createElectronSecretCipher, createStorageSecretStore } from './storage/secrets.ts'

let win: BrowserWindow | undefined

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
  const window = new BrowserWindow({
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

function manageQuit(storage: ReturnType<typeof createStorageClient>) {
  let storageClosed = false
  let closing: Promise<void> | undefined
  function beginClose() {
    closing ??= storage.close().catch(() => {})
    return closing
  }
  function finishQuit() {
    void beginClose().finally(() => {
      storageClosed = true
      app.quit()
    })
  }
  app.on('before-quit', (event) => {
    if (storageClosed) return
    event.preventDefault()
    if (!closing) finishQuit()
  })
  app.on('will-quit', (event) => {
    if (storageClosed) return
    event.preventDefault()
    if (!closing) finishQuit()
  })
}

async function start() {
  const userData = app.getPath('userData')
  const storage = createStorageClient({ dbPath: join(userData, 'sova.db') })
  manageQuit(storage)
  const cipher = createElectronSecretCipher(safeStorage)
  const settings = await openSettings(userData, applyTheme, {
    cipher,
    secrets: createStorageSecretStore(storage),
  })
  applyTheme((await settings.get()).theme)
  nativeTheme.on('updated', refreshBackground)
  registerIpc(ipcMain, settings, () => win?.webContents, storage, choosePdfFile)
  installMenu(async (theme) => {
    try {
      await settings.update({ theme })
    } catch {
      dialog.showErrorBox('sova', '无法保存主题设置')
    }
  })
  openWindow()
  app.on('activate', () => {
    if (!win) openWindow()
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
  void app.whenReady().then(start)
}
