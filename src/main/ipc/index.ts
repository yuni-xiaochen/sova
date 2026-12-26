import type { IpcMain, WebContents } from 'electron'
import { type AgentHost, createAgentHost } from '../../agent-host/index.ts'
import { IPC_INVOKE_CHANNELS, type IpcInvokeChannel } from '../../shared/ipc.ts'
import type { StorageService } from '../storage/client.ts'
import { createAgent } from './agent.ts'
import { type Handlers, RequestError, result } from './result.ts'
import type { Settings } from './settings.ts'
import { createStorageHandlers } from './storage.ts'
import { parseRequest } from './validation.ts'

export function registerIpc(
  ipc: Pick<IpcMain, 'handle'>,
  settings: Settings,
  contents: () => WebContents | undefined,
  storage: StorageService,
  choosePdfFile: () => Promise<string | null>,
  agentHost?: AgentHost,
) {
  const requirePage = (anchor: Parameters<StorageService['requirePage']>[0]) =>
    storage.requirePage(anchor)
  const host = agentHost ?? createAgentHost({ storage, settings })
  const {
    cancelDocumentTurns,
    dispose: disposeAgent,
    ...agentHandlers
  } = createAgent(requirePage, host)
  const handlers: Handlers = {
    ...createStorageHandlers(storage, {
      choosePdfFile,
      onDocumentsDeleted: (documentIds) => cancelDocumentTurns(documentIds),
    }),
    ...agentHandlers,
    'settings.get': settings.get,
    'settings.update': (patch) => settings.update(patch),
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
  return {
    dispose() {
      disposeAgent()
      if (!agentHost) host.dispose()
    },
  }
}
