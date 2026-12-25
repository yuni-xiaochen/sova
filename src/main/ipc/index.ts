import type { IpcMain, WebContents } from 'electron'
import {
  IPC_EVENT_CHANNELS,
  IPC_INVOKE_CHANNELS,
  type IpcInvokeChannel,
  type IpcInvokeRequest,
  type ThemeMode,
} from '../../shared/ipc.ts'
import { createAgent } from './agent.ts'
import { createLibrary } from './library.ts'
import { type Handlers, RequestError, result } from './result.ts'
import type { Settings } from './settings.ts'

export function registerIpc(
  ipc: Pick<IpcMain, 'handle'>,
  settings: Settings,
  contents: () => WebContents | undefined,
  applyTheme: (theme: ThemeMode) => void,
) {
  const handlers: Handlers = {
    ...createLibrary(),
    ...createAgent((payload) => {
      const target = contents()
      if (target && !target.isDestroyed()) target.send(IPC_EVENT_CHANNELS.agentStreamEvent, payload)
    }),
    'settings.get': settings.get,
    'settings.update': async (patch) => {
      const updated = await settings.update(patch)
      if (patch.theme) applyTheme(updated.theme)
      return updated
    },
  }

  function register<C extends IpcInvokeChannel>(channel: C) {
    ipc.handle(channel, (event, request: IpcInvokeRequest<C>) =>
      result(() => {
        if (event.sender !== contents() || event.senderFrame !== event.sender.mainFrame) {
          throw new RequestError({ code: 'PERMISSION_DENIED', message: 'Untrusted sender' })
        }
        return handlers[channel](request)
      }),
    )
  }
  Object.values(IPC_INVOKE_CHANNELS).forEach(register)
}
