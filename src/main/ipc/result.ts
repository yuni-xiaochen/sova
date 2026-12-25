import type { WebContents } from 'electron'
import type {
  IpcError,
  IpcInvokeChannel,
  IpcInvokeRequest,
  IpcInvokeResponse,
  IpcResult,
} from '../../shared/ipc.ts'

export type Handlers = {
  [C in IpcInvokeChannel]: (
    request: IpcInvokeRequest<C>,
    sender: WebContents,
  ) => IpcInvokeResponse<C> | Promise<IpcInvokeResponse<C>>
}

export class RequestError extends Error {
  constructor(readonly error: IpcError) {
    super(error.message)
  }
}

export function invalid(): never {
  throw new RequestError({ code: 'INVALID_INPUT', message: 'Invalid request' })
}

export async function result<T>(action: () => T | Promise<T>): Promise<IpcResult<T>> {
  try {
    return { ok: true, data: await action() }
  } catch (error) {
    return {
      ok: false,
      error:
        error instanceof RequestError
          ? error.error
          : { code: 'INTERNAL_ERROR', message: 'Operation failed' },
    }
  }
}
