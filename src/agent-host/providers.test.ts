import { describe, expect, it } from 'vitest'
import {
  PROVIDER_DEFAULTS,
  ProviderConfigurationError,
  createPiModel,
  resolveProviderRoute,
  sanitizeErrorMessage,
  validateBaseUrl,
} from './providers.ts'

describe('provider routing and defaults', () => {
  it('routes fake-agent, deepseek and openai-compatible presets with safe defaults', () => {
    expect(resolveProviderRoute('fake-agent', { label: '', baseUrl: '', model: '' })).toEqual({
      id: 'fake-agent',
      kind: 'fake-agent',
      label: '本地演示',
      baseUrl: '',
      model: '',
      provider: 'fake-agent',
    })
    expect(resolveProviderRoute('deepseek', { baseUrl: '', model: '' })).toEqual({
      id: 'deepseek',
      kind: 'pi',
      label: 'DeepSeek',
      baseUrl: PROVIDER_DEFAULTS.deepseek.baseUrl,
      model: 'deepseek-chat',
      provider: 'deepseek',
    })
    expect(resolveProviderRoute('openai-compatible', { baseUrl: '', model: '' })).toEqual({
      id: 'openai-compatible',
      kind: 'pi',
      label: 'OpenAI 兼容',
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4o-mini',
      provider: 'openai-compatible',
    })
    expect(
      resolveProviderRoute('openai-compatible', {
        label: '本地网关',
        baseUrl: 'http://127.0.0.1:11434/v1/',
        model: 'qwen2.5',
      }),
    ).toMatchObject({
      label: '本地网关',
      baseUrl: 'http://127.0.0.1:11434/v1',
      model: 'qwen2.5',
      provider: 'openai-compatible',
    })
  })

  it('creates openai-completions models with compat overrides for custom providers', () => {
    const deepseek = createPiModel(resolveProviderRoute('deepseek', { baseUrl: '', model: '' }))
    expect(deepseek).toMatchObject({
      id: 'deepseek-chat',
      api: 'openai-completions',
      provider: 'deepseek',
      baseUrl: 'https://api.deepseek.com',
      reasoning: false,
    })
    expect(deepseek.compat).toBeUndefined()
    const custom = createPiModel(
      resolveProviderRoute('openai-compatible', { baseUrl: 'http://localhost:1234/v1', model: 'm' }),
    )
    expect(custom.compat).toMatchObject({
      supportsStore: false,
      supportsDeveloperRole: false,
      maxTokensField: 'max_tokens',
      supportsStrictMode: false,
    })
  })

  it('validates base URLs and rejects non-http protocols, credentials and malformed values', () => {
    expect(validateBaseUrl(' https://api.deepseek.com/ ')).toBe('https://api.deepseek.com')
    expect(validateBaseUrl('http://127.0.0.1:8080/v1')).toBe('http://127.0.0.1:8080/v1')
    for (const bad of [
      '',
      'not a url',
      'file:///etc/passwd',
      'ftp://example.com',
      'javascript:alert(1)',
      'https://user:pass@example.com/v1',
      'https://example.com/v1?api_key=1',
      'https://example.com/v1#hash',
      'https://example.com/v1 extra',
    ]) {
      expect(() => validateBaseUrl(bad), bad).toThrow(ProviderConfigurationError)
    }
    expect(() => resolveProviderRoute('deepseek', { baseUrl: 'file:///tmp/x', model: '' })).toThrow(
      ProviderConfigurationError,
    )
  })
})

describe('sanitizeErrorMessage', () => {
  it('redacts API keys, bearer tokens, sk- prefixes and local absolute paths', () => {
    const secret = 'my-super-secret-key-123'
    const raw = [
      `401 Unauthorized: key ${secret} rejected`,
      'Authorization: Bearer abc.def-ghi_123',
      'fallback sk-proj-1234567890abcdef',
      "open 'C:\\Users\\Alice\\Documents\\sova\\secret.pdf' failed",
      'raw C:\\Users\\Alice\\file.pdf missing',
      'posix /home/alice/.sova/sova.db unreadable',
      "quoted '/home/alice/My Documents/note.pdf'",
      'endpoint https://api.deepseek.com/chat/completions still shown',
    ].join(' | ')
    const clean = sanitizeErrorMessage(new Error(raw), secret)
    expect(clean).not.toContain(secret)
    expect(clean).not.toContain('abc.def-ghi_123')
    expect(clean).not.toContain('sk-proj-1234567890abcdef')
    expect(clean).not.toContain('C:\\Users\\Alice')
    expect(clean).not.toContain('/home/alice')
    expect(clean).not.toContain('My Documents')
    expect(clean).toContain('[redacted]')
    expect(clean).toContain('[path]')
    expect(clean).toContain('https://api.deepseek.com/chat/completions')
  })

  it('returns a stable fallback for empty or unknown errors', () => {
    expect(sanitizeErrorMessage(undefined)).toBe('模型服务请求失败，请检查网络与模型配置。')
    expect(sanitizeErrorMessage('   ')).toBe('模型服务请求失败，请检查网络与模型配置。')
    expect(sanitizeErrorMessage({ message: 'boom' })).toBe('boom')
  })
})
