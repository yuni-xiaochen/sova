import type {
  AgentProvider,
  AgentStreamEvent,
  AgentTurnRequest,
} from '../shared/agent.ts'
import type { AppSettings, ModelProviderPresetId } from '../shared/ipc.ts'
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
export { createAgentTools, createRoleTools, authorizedDocumentId } from './tools.ts'
export type { AgentToolRuntime, AgentToolStorage } from './tools.ts'
export { PiAgentProvider, buildUserPrompt } from './pi-provider.ts'
export type { PiAgentProviderDependencies, PiTurnOptions } from './pi-provider.ts'

export interface AgentHostSettings {
  get(): Promise<AppSettings>
  getProviderApiKey(providerId: ModelProviderPresetId): Promise<string | undefined>
}

export interface AgentHostDependencies {
  storage: AgentToolStorage
  settings: AgentHostSettings
  fake?: AgentProvider
  pi?: PiAgentProvider
  pdf?: AgentToolPdfOptions
  now?: () => string
}

export type AgentHostLike = Pick<AgentHost, 'streamTurn' | 'clearDocumentSessions' | 'dispose'>

/**
 * Routes turns to FakeAgent or the Pi Agent SDK according to the active provider in settings.
 */
export class AgentHost {
  private readonly fake: AgentProvider
  private readonly pi: PiAgentProvider

  constructor(private readonly dependencies: AgentHostDependencies) {
    this.fake = dependencies.fake ?? new FakeAgentProvider()
    this.pi =
      dependencies.pi ??
      new PiAgentProvider({
        storage: dependencies.storage,
        getProviderApiKey: (providerId) => dependencies.settings.getProviderApiKey(providerId),
        pdf: dependencies.pdf,
        now: dependencies.now,
      })
  }

  async *streamTurn(
    request: AgentTurnRequest,
    signal?: AbortSignal,
  ): AsyncIterable<AgentStreamEvent> {
    let settings: AppSettings | undefined
    let setupError: string | undefined
    try {
      settings = await this.dependencies.settings.get()
    } catch {
      setupError = '读取模型设置失败，请检查本地存储。'
    }
    let started = false
    let terminalSeen = false
    const wrap = async function* (
      this: AgentHost,
      inner: AsyncIterable<AgentStreamEvent>,
    ): AsyncIterable<AgentStreamEvent> {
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
        return
      }
    }.bind(this)

    if (!settings) {
      started = true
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

    const active = settings.activeProvider
    if (active === 'fake-agent') {
      yield* wrap(this.fake.streamTurn(request, signal))
      return
    }
    const turnOptions: PiTurnOptions = { providerId: active, config: settings.providers[active] }
    yield* wrap(this.pi.streamTurn(request, signal, turnOptions))
  }

  private timestamp() {
    return this.dependencies.now?.() ?? new Date().toISOString()
  }

  clearDocumentSessions(documentIds: string[]) {
    this.pi.clearDocumentSessions(documentIds)
  }

  clearSession(sessionId: string) {
    this.pi.clearSession(sessionId)
  }

  dispose() {
    this.pi.dispose()
    const fake = this.fake as AgentProvider & { dispose?: () => void }
    fake.dispose?.()
  }
}

export function createAgentHost(dependencies: AgentHostDependencies): AgentHost {
  return new AgentHost(dependencies)
}
