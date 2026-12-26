import type { Model, OpenAICompletionsCompat } from '@mariozechner/pi-ai'
import type { ModelProviderConfig, ModelProviderPresetId } from '../shared/ipc.ts'
import { validateProviderBaseUrl } from '../shared/provider.ts'

export { sanitizeErrorMessage } from './redaction.ts'

export interface ProviderDefaults {
  label: string
  baseUrl: string
  model: string
}

export const PROVIDER_DEFAULTS: Record<ModelProviderPresetId, ProviderDefaults> = {
  'fake-agent': { label: '本地演示', baseUrl: '', model: '' },
  deepseek: { label: 'DeepSeek', baseUrl: 'https://api.deepseek.com', model: 'deepseek-chat' },
  'openai-compatible': {
    label: 'OpenAI 兼容',
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-4o-mini',
  },
}

export class ProviderConfigurationError extends Error {
  readonly code = 'PROVIDER_ERROR'

  constructor(message: string) {
    super(message)
    this.name = 'ProviderConfigurationError'
  }
}

export interface ResolvedProviderRoute {
  id: ModelProviderPresetId
  kind: 'fake-agent' | 'pi'
  label: string
  baseUrl: string
  model: string
  provider: string
}

export function validateBaseUrl(raw: unknown): string {
  const result = validateProviderBaseUrl(raw)
  if (!result.ok) throw new ProviderConfigurationError(result.message)
  return result.value
}

export function resolveProviderRoute(
  providerId: ModelProviderPresetId,
  config?: Partial<Pick<ModelProviderConfig, 'label' | 'baseUrl' | 'model'>>,
): ResolvedProviderRoute {
  const defaults = PROVIDER_DEFAULTS[providerId]
  if (!defaults) throw new ProviderConfigurationError('未知的模型服务预设')
  const label = config?.label?.trim() || defaults.label
  if (providerId === 'fake-agent') {
    return { id: providerId, kind: 'fake-agent', label, baseUrl: '', model: '', provider: 'fake-agent' }
  }
  const baseUrl = validateBaseUrl(config?.baseUrl?.trim() || defaults.baseUrl)
  const model = config?.model?.trim() || defaults.model
  if (!model || model.length > 200 || /[\u0000-\u001f\u007f]/.test(model)) {
    throw new ProviderConfigurationError('模型名称无效')
  }
  return {
    id: providerId,
    kind: 'pi',
    label,
    baseUrl,
    model,
    provider: providerId === 'deepseek' ? 'deepseek' : 'openai-compatible',
  }
}

const OPENAI_COMPATIBLE: OpenAICompletionsCompat = {
  supportsStore: false,
  supportsDeveloperRole: false,
  supportsReasoningEffort: false,
  supportsUsageInStreaming: true,
  maxTokensField: 'max_tokens',
  supportsStrictMode: false,
  supportsLongCacheRetention: false,
}

export function createPiModel(route: ResolvedProviderRoute): Model<'openai-completions'> {
  if (route.kind !== 'pi') throw new ProviderConfigurationError('该预设不是远程模型')
  return {
    id: route.model,
    name: route.model,
    api: 'openai-completions',
    provider: route.provider,
    baseUrl: route.baseUrl,
    reasoning: false,
    input: ['text'],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 128_000,
    maxTokens: 4096,
    ...(route.id === 'openai-compatible' ? { compat: OPENAI_COMPATIBLE } : {}),
  }
}
