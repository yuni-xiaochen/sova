import type { SovaIpcApi } from '../shared/ipc.ts'

declare global {
  interface Window {
    sova: SovaIpcApi
  }
}
