import { contextBridge, ipcRenderer } from 'electron'
import {
  IPC_EVENT_CHANNELS,
  IPC_INVOKE_CHANNELS,
  type AgentStreamPushEvent,
  type SovaIpcApi,
} from '../shared/ipc.ts'

const theme = process.argv.find((arg) => arg.startsWith('--sova-initial-theme='))?.split('=')[1]
function setInitialTheme() {
  if (theme === 'light' || theme === 'dark') document.documentElement.dataset.theme = theme
}
if (document.documentElement) {
  setInitialTheme()
} else {
  // Apply as soon as <html> exists, before stylesheets and deferred modules load.
  const observer = new MutationObserver(() => {
    if (!document.documentElement) return
    observer.disconnect()
    setInitialTheme()
  })
  observer.observe(document, { childList: true })
}

// Internal invalidation only. The page reads the new value via settings.get.
ipcRenderer.on('sova:menu-theme', () => window.dispatchEvent(new Event('sova:menu-theme')))

const api: SovaIpcApi = {
  async invoke(...args) {
    const [channel, ...payload] = args
    if (!Object.values(IPC_INVOKE_CHANNELS).includes(channel)) {
      return { ok: false, error: { code: 'PERMISSION_DENIED', message: 'Channel not allowed' } }
    }
    try {
      return await ipcRenderer.invoke(channel, ...payload)
    } catch {
      return { ok: false, error: { code: 'INTERNAL_ERROR', message: 'IPC request failed' } }
    }
  },
  on(channel, listener) {
    if (!Object.values(IPC_EVENT_CHANNELS).includes(channel) || typeof listener !== 'function') {
      return () => {}
    }
    const wrapper = (_event: unknown, payload: AgentStreamPushEvent) => listener(payload)
    ipcRenderer.on(channel, wrapper)
    return () => {
      ipcRenderer.removeListener(channel, wrapper)
    }
  },
}

contextBridge.exposeInMainWorld('sova', api)
