export type BaseUrlValidationResult =
  | { ok: true; value: string }
  | { ok: false; message: string }

/**
 * Validates and normalizes an OpenAI-compatible provider base URL.
 * Shared by main-process routing and the renderer settings dialog so both enforce
 * identical rules (http/https only, no embedded credentials, query or fragment).
 */
export function validateProviderBaseUrl(raw: unknown): BaseUrlValidationResult {
  if (typeof raw !== 'string') return { ok: false, message: 'Base URL 必须是字符串' }
  const trimmed = raw.trim()
  if (!trimmed || trimmed.length > 2048 || /[\u0000-\u001f\u007f\s]/.test(trimmed)) {
    return { ok: false, message: 'Base URL 无效' }
  }
  // Reject trailing empty query/fragment markers that URL normalization would drop.
  if (/[?#]$/.test(trimmed)) {
    return { ok: false, message: 'Base URL 不应包含查询参数或片段' }
  }
  let url: URL
  try {
    url = new URL(trimmed)
  } catch {
    return { ok: false, message: 'Base URL 无效' }
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return { ok: false, message: 'Base URL 仅支持 http 或 https 协议' }
  }
  if (!url.hostname) return { ok: false, message: 'Base URL 缺少主机名' }
  if (url.username || url.password) {
    return { ok: false, message: 'Base URL 不应包含用户名或密码' }
  }
  if (url.search || url.hash) {
    return { ok: false, message: 'Base URL 不应包含查询参数或片段' }
  }
  const normalized = url.toString().replace(/\/+$/, '')
  return { ok: true, value: normalized || `${url.protocol}//${url.host}` }
}
