const REDACTED = '[redacted]'
const PATH_MARKER = '[path]'
const REDACTION_MARKERS = ['[redacted]', '***', '[hidden]', '<redacted>']

function markerFor(secret?: string) {
  if (!secret) return REDACTED
  return REDACTION_MARKERS.find((marker) => !marker.includes(secret)) ?? '***'
}

function escapeRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** Replaces occurrences of the current turn secret in a single string. */
export function redactSecretText(text: string, secret?: string): string {
  if (!secret || !text || !text.includes(secret)) return text
  return text.replaceAll(secret, markerFor(secret))
}

/** Recursively replaces the current turn secret in plain objects/arrays/strings, dropping leaked keys. */
export function redactSecretValue<T>(value: T, secret?: string): T {
  if (!secret) return value
  if (typeof value === 'string') return redactSecretText(value, secret) as T
  if (Array.isArray(value)) return value.map((item) => redactSecretValue(item, secret)) as T
  if (value && typeof value === 'object') {
    if (value instanceof Date || Buffer.isBuffer(value)) return value
    const proto = Object.getPrototypeOf(value)
    if (proto === Object.prototype || proto === null) {
      const output: Record<string, unknown> = {}
      for (const [key, item] of Object.entries(value)) {
        if (key.includes(secret)) continue
        output[key] = redactSecretValue(item, secret)
      }
      return output as T
    }
  }
  return value
}

export interface StreamSecretRedactor {
  readonly redacted: boolean
  push(chunk: string): string
  flush(): string
  redact(text: string): string
}

/**
 * Streaming secret redactor. Holds back `secret.length - 1` trailing characters so
 * secrets split across arbitrary chunk boundaries are replaced before leaving the host.
 */
export function createStreamSecretRedactor(secret?: string): StreamSecretRedactor {
  const active = Boolean(secret && secret.length > 0)
  let buffer = ''
  let redacted = false
  const key = secret ?? ''
  const marker = markerFor(key)
  return {
    get redacted() {
      return redacted
    },
    redact(text: string) {
      const replaced = redactSecretText(text, key)
      if (replaced !== text) redacted = true
      return replaced
    },
    push(chunk: string) {
      if (!active) return chunk
      buffer += chunk
      let output = ''
      while (true) {
        const index = buffer.indexOf(key)
        if (index === -1) break
        output += buffer.slice(0, index) + marker
        buffer = buffer.slice(index + key.length)
        redacted = true
      }
      // Only hold back the longest suffix that could be the start of a secret split
      // across chunks, so ordinary text still streams immediately.
      const maxKeep = Math.min(buffer.length, key.length - 1)
      let keep = 0
      for (let length = maxKeep; length > 0; length--) {
        if (buffer.endsWith(key.slice(0, length))) {
          keep = length
          break
        }
      }
      if (buffer.length > keep) {
        output += buffer.slice(0, buffer.length - keep)
        buffer = buffer.slice(buffer.length - keep)
      }
      return output
    },
    flush() {
      if (!active) return ''
      const rest = buffer
      buffer = ''
      if (rest.includes(key)) {
        redacted = true
        return rest.replaceAll(key, marker)
      }
      return rest
    },
  }
}

function redactText(text: string, secret?: string): string {
  const marker = markerFor(secret)
  let result = text
  if (secret && secret.length > 0) {
    result = result.replace(new RegExp(escapeRegExp(secret), 'g'), marker)
  }
  result = result.replace(/\bBearer[:\s]+[A-Za-z0-9._~+/=:-]+/gi, `Bearer ${marker}`)
  result = result.replace(/\bsk-[A-Za-z0-9._~+/=:-]{4,}/gi, marker)
  result = result.replace(/([?&](?:api_key|key|token|access_token)=)[^&\s]+/gi, `$1${marker}`)
  // Quoted absolute paths may contain spaces; unquoted paths may contain spaces in segments.
  result = result.replace(/(['"`])(?:[A-Za-z]:[\\/]|\\\\|\/)[^'"`\r\n]*\1/g, `$1${PATH_MARKER}$1`)
  result = result.replace(/\\\\[A-Za-z0-9._$-]+(?:\\[^\r\n"'`<>|?*()]+)+/g, PATH_MARKER)
  result = result.replace(
    /(?<![A-Za-z0-9_])[A-Za-z]:[\\/](?:[^\\/\r\n"'`<>|?*:]+[\\/])*[^\\/\r\n"'`<>|?*:]+?\.[A-Za-z0-9]{1,8}(?=$|[\s"'`()\[\]{},;:])/g,
    PATH_MARKER,
  )
  result = result.replace(
    /(?<![A-Za-z0-9_])[A-Za-z]:[\\/][^\r\n"'`<>|?*()\[\]{}]*/g,
    PATH_MARKER,
  )
  result = result.replace(
    /(?<![:\w/])\/(?!\/)(?:[^/\r\n"'`<>|?*()]*?\/)*[^/\r\n"'`<>|?*()]+?\.[A-Za-z0-9]{1,8}(?=$|[\s"'`()\[\]{},;:])/g,
    PATH_MARKER,
  )
  result = result.replace(
    /(?<![:\w/])\/(?!\/)[^\s\r\n"'`<>|?*()\[\]{}][^\r\n"'`<>|?*()\[\]{}]*/g,
    PATH_MARKER,
  )
  return result
}

/**
 * Removes provider secrets, bearer tokens, `sk-` tokens, query credentials and local
 * absolute paths (including paths containing spaces) before an error reaches the renderer.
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
