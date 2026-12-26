import { describe, expect, it } from 'vitest'
import {
  PROVIDER_DEFAULTS,
  ProviderConfigurationError,
  createPiModel,
  resolveProviderRoute,
  sanitizeErrorMessage,
  validateBaseUrl,
} from './providers.ts'
import { createStreamSecretRedactor, redactSecretValue } from './redaction.ts'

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
    expect(validateBaseUrl('http://localhost:11434/v1')).toBe('http://localhost:11434/v1')
    for (const bad of [
      '',
      'not a url',
      'file:///etc/passwd',
      'ftp://example.com',
      'javascript:alert(1)',
      'https://user:pass@example.com/v1',
      'https://example.com/v1?api_key=1',
      'https://example.com/v1#hash',
      'https://example.com/v1?',
      'https://example.com/v1#',
      'https://example.com/v1?#',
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

  it('redacts spaced Windows/POSIX paths, root files and extended sk- tokens', () => {
    const raw = [
      'open C:\\Users\\John Doe\\Documents\\my file.pdf failed',
      'read C:\\Program Files\\sova app\\config without-extension missing',
      'posix /home/alice/My Documents/note.pdf unreadable',
      'root /file.pdf missing',
      'token sk-proj-abc.def/ghi+jkl== rejected',
      'token sk-ant-api03-abc_def.ghi:jkl rejected',
      'url https://api.deepseek.com/chat/completions ok',
    ].join(' | ')
    const clean = sanitizeErrorMessage(new Error(raw))
    expect(clean).not.toContain('John Doe')
    expect(clean).not.toContain('Program Files')
    expect(clean).not.toContain('My Documents')
    expect(clean).not.toContain('/file.pdf')
    expect(clean).not.toContain('sk-proj-abc.def/ghi+jkl==')
    expect(clean).not.toContain('sk-ant-api03-abc_def.ghi:jkl')
    expect(clean).toContain('[path]')
    expect(clean).toContain('[redacted]')
    expect(clean).toContain('https://api.deepseek.com/chat/completions')
    expect(clean).toContain('ok')
  })

  it('redacts spaced no-extension absolute paths and colon-suffixed token tails', () => {
    const raw = [
      'C:\\Users\\Alice Smith\\secret folder failed',
      '/Users/alice/my dir unreadable',
      'sk-proj-abc:def/ghi== rejected',
      'url https://api.deepseek.com/chat/completions ok',
    ].join(' | ')
    const clean = sanitizeErrorMessage(new Error(raw))
    expect(clean).not.toContain('Alice Smith')
    expect(clean).not.toContain('secret folder')
    expect(clean).not.toContain('/Users/alice')
    expect(clean).not.toContain('my dir')
    expect(clean).not.toContain('sk-proj-abc:def/ghi==')
    expect(clean).toContain('[path]')
    expect(clean).toContain('[redacted]')
    expect(clean).toContain('https://api.deepseek.com/chat/completions')
    expect(clean).toContain('ok')
  })

  it('redacts absolute paths with parentheses or brackets inside path segments', () => {
    const raw = [
      'open C:\\Program Files (x86)\\Private Folder\\Paper Draft | next ok',
      'read "/Users/alice/My Books (2024)/Paper [v2]" denied | tail',
    ].join(' | ')
    const clean = sanitizeErrorMessage(new Error(raw))
    expect(clean).not.toContain('x86')
    expect(clean).not.toContain('Private Folder')
    expect(clean).not.toContain('Paper Draft')
    expect(clean).not.toContain('My Books')
    expect(clean).not.toContain('Paper [v2]')
    expect(clean).toContain('[path]')
    expect(clean).toContain('next ok')
    expect(clean).toContain('denied')
    expect(clean).toContain('tail')
  })

  it('returns a stable fallback for empty or unknown errors', () => {
    expect(sanitizeErrorMessage(undefined)).toBe('模型服务请求失败，请检查网络与模型配置。')
    expect(sanitizeErrorMessage('   ')).toBe('模型服务请求失败，请检查网络与模型配置。')
    expect(sanitizeErrorMessage({ message: 'boom' })).toBe('boom')
  })
})

describe('streaming and deep secret redaction', () => {
  it('redacts secrets split across arbitrary chunk boundaries and flushes the tail', () => {
    const secret = 'sk-split-secret-1234567890'
    const redactor = createStreamSecretRedactor(secret)
    const chunks = [
      '前缀 ',
      secret.slice(0, 5),
      secret.slice(5, 13),
      secret.slice(13, 20),
      secret.slice(20) + ' 中间',
      ` 再出现 ${secret} 尾巴`,
    ]
    let output = ''
    for (const chunk of chunks) output += redactor.push(chunk)
    output += redactor.flush()
    expect(output).toBe('前缀 [redacted] 中间 再出现 [redacted] 尾巴')
    expect(output).not.toContain(secret)
    expect(redactor.redacted).toBe(true)
  })

  it('deep-redacts events and message history structures', () => {
    const secret = 'sk-deep-secret-abcdef'
    const value = {
      content: [
        { type: 'text', text: `title ${secret}` },
        { type: 'toolCall', arguments: { title: `body ${secret}`, count: 2 } },
      ],
      nested: [`${secret}`, { keep: false }],
    }
    const redacted = redactSecretValue(value, secret)
    expect(JSON.stringify(redacted)).not.toContain(secret)
    expect(JSON.stringify(redacted)).toContain('[redacted]')
    expect(redacted).not.toBe(value)
    expect(value.content[0]!.text).toContain(secret)
    expect(redactSecretValue(value, undefined)).toBe(value)
  })
})
