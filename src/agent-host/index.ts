import type { AgentProvider, AgentStreamEvent, AgentTurnRequest } from '../shared/agent.ts'
import type { ModelProviderConfig, ModelProviderPresetId } from '../shared/ipc.ts'
import { FakeAgentProvider } from '../../tools/fake-agent/provider.ts'
import { sanitizeErrorMessage } from './providers.ts'
import { PiAgentProvider, type PiTurnOptions } from './pi-provider.ts'
import type { AgentToolPdfOptions, AgentToolStorage } from './tools.ts'

export { AGENT_ROLES, AGENT_ROLE_LIST, getAgentRole, roleTools, roleLabel } from './roles.ts'
export type { AgentRoleDefinition, AgentToolName } from './roles.ts'
export {
  PROVIDER_DEFAULTS,
  ProviderConfigurationError,
  createPiModel,
  resolveProviderRoute,
  sanitizeErrorMessage,
  validateBaseUrl,
} from './providers.ts'
export {
  createStreamSecretRedactor,
  redactSecretText,
  redactSecretValue,
} from './redaction.ts'
export { createVerifiedStreamFn, describeSseFailure } from './openai-stream.ts'
export { createEventMapper, summarizeToolCall } from './event-mapper.ts'
export type {
  AgentEventMapper,
  EventMapperOptions,
  MapperCustomEvent,
  MapperOutcome,
  MapperSdkEvent,
} from './event-mapper.ts'
export { readPdfContext, resolvePdfAssets } from './pdf-context.ts'
export type { PdfContextResult, PdfContextStatus, PdfContextStorage } from './pdf-context.ts'
export { extractPdfText, trimPdfPages } from './pdf-extract.ts'
export { createAgentTools, createRoleTools, authorizedDocumentId } from './tools.ts'
export type { AgentToolRuntime, AgentToolStorage } from './tools.ts'
export { PiAgentProvider, buildUserPrompt } from './pi-provider.ts'
export type { PiAgentProviderDependencies, PiTurnOptions } from './pi-provider.ts'

export interface AgentHostProviderAccess {
  activeProvider: ModelProviderPresetId
  config: ModelProviderConfig
  apiKey?: string
}

export interface AgentHostSettings {
  getActiveProviderAccess(): Promise<AgentHostProviderAccess>
}

export interface AgentHostDependencies {
  storage: AgentToolStorage
  settings: AgentHostSettings
  fake?: AgentProvider
  pi?: PiAgentProvider
  pdf?: AgentToolPdfOptions
  now?: () => string
}

export type AgentHostLike = Pick<
  AgentHost,
  'streamTurn' | 'clearDocumentSessions' | 'clearSession' | 'dispose'
>

/**
 * Routes turns to FakeAgent or the Pi Agent SDK using an atomic active-provider
 * snapshot (route config + decrypted key read in one settings task).
 */
export class AgentHost {
  private readonly fake: AgentProvider
  private readonly pi: PiAgentProvider
  private readonly activeControllers = new Set<AbortController>()
  private disposed = false

  constructor(private readonly dependencies: AgentHostDependencies) {
    this.fake = dependencies.fake ?? new FakeAgentProvider()
    this.pi =
      dependencies.pi ??
      new PiAgentProvider({
        storage: dependencies.storage,
        pdf: dependencies.pdf,
        now: dependencies.now,
      })
  }

  private timestamp() {
    return this.dependencies.now?.() ?? new Date().toISOString()
  }

  private *shutdownEvents(request: AgentTurnRequest): Generator<AgentStreamEvent> {
    yield {
      type: 'turn.started',
      turnId: request.turnId,
      role: request.role,
      startedAt: this.timestamp(),
    }
    yield {
      type: 'turn.error',
      turnId: request.turnId,
      code: 'CANCELLED',
      message: 'Agent host is shutting down',
    }
  }

  private async *wrap(
    request: AgentTurnRequest,
    inner: AsyncIterable<AgentStreamEvent>,
    signal?: AbortSignal,
  ): AsyncIterable<AgentStreamEvent> {
    let started = false
    let terminalSeen = false
    try {
      for await (const event of inner) {
        if (event.type === 'turn.started') started = true
        if (event.type === 'turn.completed' || event.type === 'turn.error') terminalSeen = true
        yield event
        if (terminalSeen) return
      }
    } catch (error) {
      if (terminalSeen) return
      if (!started) {
        started = true
        yield {
          type: 'turn.started',
          turnId: request.turnId,
          role: request.role,
          startedAt: this.timestamp(),
        }
      }
      const cancelled = signal?.aborted === true
      yield cancelled
        ? { type: 'turn.error', turnId: request.turnId, code: 'CANCELLED', message: 'Turn cancelled' }
        : {
            type: 'turn.error',
            turnId: request.turnId,
            code: 'PROVIDER_ERROR',
            message: sanitizeErrorMessage(error),
          }
    }
  }

  async *streamTurn(
    request: AgentTurnRequest,
    signal?: AbortSignal,
  ): AsyncIterable<AgentStreamEvent> {
    if (this.disposed) {
      yield* this.shutdownEvents(request)
      return
    }
    let access: AgentHostProviderAccess | undefined
    let setupError: string | undefined
    try {
      access = await this.dependencies.settings.getActiveProviderAccess()
    } catch {
      setupError = '读取模型设置失败，请检查本地存储。'
    }
    if (this.disposed) {
      yield* this.shutdownEvents(request)
      return
    }
    if (!access) {
      yield {
        type: 'turn.started',
        turnId: request.turnId,
        role: request.role,
        startedAt: this.timestamp(),
      }
      yield {
        type: 'turn.error',
        turnId: request.turnId,
        code: 'PROVIDER_ERROR',
        message: setupError!,
      }
      return
    }

    const controller = new AbortController()
    this.activeControllers.add(controller)
    const forwardAbort = () => controller.abort(signal?.reason)
    if (signal?.aborted) forwardAbort()
    else signal?.addEventListener('abort', forwardAbort, { once: true })
    try {
      const active = access.activeProvider
      if (active === 'fake-agent') {
        yield* this.wrap(request, this.fake.streamTurn(request, controller.signal), controller.signal)
        return
      }
      const turnOptions: PiTurnOptions = {
        providerId: active,
        config: access.config,
        ...(access.apiKey !== undefined ? { apiKey: access.apiKey } : {}),
      }
      yield* this.wrap(
        request,
        this.pi.streamTurn(request, controller.signal, turnOptions),
        controller.signal,
      )
    } finally {
      signal?.removeEventListener('abort', forwardAbort)
      this.activeControllers.delete(controller)
    }
  }

  clearDocumentSessions(documentIds: string[]) {
    this.pi.clearDocumentSessions(documentIds)
  }

  clearSession(sessionId: string) {
    this.pi.clearSession(sessionId)
  }

  dispose() {
    if (this.disposed) return
    this.disposed = true
    for (const controller of [...this.activeControllers]) controller.abort()
    this.activeControllers.clear()
    this.pi.dispose()
    const fake = this.fake as AgentProvider & { dispose?: () => void }
    fake.dispose?.()
  }
}

export function createAgentHost(dependencies: AgentHostDependencies): AgentHost {
  return new AgentHost(dependencies)
}
