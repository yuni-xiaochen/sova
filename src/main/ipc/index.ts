import type { IpcMain, WebContents } from 'electron'
import { IPC_INVOKE_CHANNELS, type IpcInvokeChannel, type ThemeMode } from '../../shared/ipc.ts'
import { createAgent } from './agent.ts'
import { createLibrary } from './library.ts'
import { type Handlers, RequestError, result } from './result.ts'
import type { Settings } from './settings.ts'
import { parseRequest } from './validation.ts'

export function registerIpc(
  ipc: Pick<IpcMain, 'handle'>,
  settings: Settings,
  contents: () => WebContents | undefined,
  applyTheme: (theme: ThemeMode) => void,
) {
  const handlers: Handlers = {
    ...createLibrary(),
    ...createAgent(),
    'settings.get': settings.get,
    'settings.update': async (patch) => {
      const updated = await settings.update(patch)
      if (patch.theme) applyTheme(updated.theme)
      return updated
    },
  }

  function register<C extends IpcInvokeChannel>(channel: C) {
    ipc.handle(channel, (event, ...args: unknown[]) =>
      result(() => {
        if (
          event.sender !== contents() ||
          event.sender.isDestroyed() ||
          event.senderFrame !== event.sender.mainFrame
        ) {
          throw new RequestError({ code: 'PERMISSION_DENIED', message: 'Untrusted sender' })
        }
        return handlers[channel](parseRequest(channel, args), event.sender)
      }),
    )
  }
  Object.values(IPC_INVOKE_CHANNELS).forEach(register)
}
