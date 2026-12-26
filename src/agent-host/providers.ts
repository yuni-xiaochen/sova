import type { Model, OpenAICompletionsCompat } from '@mariozechner/pi-ai'
import type { ModelProviderConfig, ModelProviderPresetId } from '../shared/ipc.ts'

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
  if (typeof raw !== 'string') throw new ProviderConfigurationError('Base URL 必须是字符串')
  const trimmed = raw.trim()
  if (!trimmed || trimmed.length > 2048 || /[\u0000-\u001f\u007f\s]/.test(trimmed)) {
    throw new ProviderConfigurationError('Base URL 无效')
  }
  let url: URL
  try {
    url = new URL(trimmed)
  } catch {
    throw new ProviderConfigurationError('Base URL 无效')
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new ProviderConfigurationError('Base URL 仅支持 http 或 https 协议')
  }
  if (!url.hostname) throw new ProviderConfigurationError('Base URL 缺少主机名')
  if (url.username || url.password) {
    throw new ProviderConfigurationError('Base URL 不应包含用户名或密码')
  }
  if (url.search || url.hash) throw new ProviderConfigurationError('Base URL 不应包含查询参数或片段')
  const normalized = url.toString().replace(/\/+$/, '')
  return normalized || `${url.protocol}//${url.host}`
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

const REDACTED = '[redacted]'
const PATH_MARKER = '[path]'

function escapeRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function redactText(text: string, secret?: string): string {
  let result = text
  if (secret && secret.length > 0) {
    result = result.replace(new RegExp(escapeRegExp(secret), 'g'), REDACTED)
  }
  result = result.replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, `Bearer ${REDACTED}`)
  result = result.replace(/\bsk-[A-Za-z0-9_-]{4,}\b/g, REDACTED)
  result = result.replace(/([?&](?:api_key|key|token|access_token)=)[^&\s]+/gi, `$1${REDACTED}`)
  // Quoted absolute paths may contain spaces; unquoted paths end at whitespace or punctuation.
  result = result.replace(/(['"`])(?:[A-Za-z]:[\\/]|\/\/|\/)(?!\/)[^'"`\r\n]*\1/g, `$1${PATH_MARKER}$1`)
  result = result.replace(/(['"`])(?:\\)*[A-Za-z]:[\\/][^'"`\r\n]*\1/g, `$1${PATH_MARKER}$1`)
  result = result.replace(/\\\\[A-Za-z0-9._$-]+(?:\\[^\s"'`<>|?*()\r\n]+)+/g, PATH_MARKER)
  result = result.replace(/(?<![A-Za-z0-9_])[A-Za-z]:[\\/][^\s"'`<>|?*()\r\n]+/g, PATH_MARKER)
  result = result.replace(/(?<![:\w/])\/(?:[^\s/"'`<>|?*()\\\r\n]+\/)+[^\s"'`<>|?*()\\\r\n]*/g, PATH_MARKER)
  return result
}

/**
 * Removes provider secrets, bearer tokens, and local absolute paths from an error before it
 * reaches the renderer or logs. Never echoes the API key that triggered the error.
 */
export function sanitizeErrorMessage(error: unknown, secret?: string): string {
  let raw = ''
  if (error instanceof Error) raw = error.message
  else if (typeof error === 'string') raw = error
  else if (error && typeof error === 'object' && 'message' in error) {
    const message = (error as { message?: unknown }).message
    if (typeof message === 'string') raw = message
  }
  const cleaned = redactText(raw, secret)
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 500)
  return cleaned || '模型服务请求失败，请检查网络与模型配置。'
}
