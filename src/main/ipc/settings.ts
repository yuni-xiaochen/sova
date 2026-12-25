import { readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type {
  AppSettings,
  ModelProviderConfig,
  ModelProviderPresetId,
  UpdateSettingsRequest,
} from '../../shared/ipc.ts'
import { invalid, RequestError } from './result.ts'

const ids = ['openai-compatible', 'deepseek', 'fake-agent'] as const
const themes = ['system', 'light', 'dark'] as const

function preset(id: ModelProviderPresetId, label: string): ModelProviderConfig {
  return { id, label, baseUrl: '', model: '', hasApiKey: false }
}

function defaults(): AppSettings {
  return {
    theme: 'system',
    activeProvider: 'fake-agent',
    providers: {
      'openai-compatible': preset('openai-compatible', 'OpenAI 兼容'),
      deepseek: preset('deepseek', 'DeepSeek'),
      'fake-agent': preset('fake-agent', '本地演示'),
    },
    updatedAt: new Date().toISOString(),
  }
}

// Rebuild from known fields even when reading an existing settings file.
function merge(current: AppSettings, patch: UpdateSettingsRequest, disk = false): AppSettings {
  const next = structuredClone(current)
  if (patch.theme !== undefined) {
    if (!themes.includes(patch.theme)) invalid()
    next.theme = patch.theme
  }
  if (patch.activeProvider !== undefined) {
    if (!ids.includes(patch.activeProvider)) invalid()
    next.activeProvider = patch.activeProvider
  }
  for (const id of ids) {
    const input = patch.providers?.[id]
    if (!input) continue
    const target = next.providers[id]
    for (const field of ['label', 'baseUrl', 'model'] as const) {
      const value = input[field]
      if (value === undefined) continue
      if (typeof value !== 'string') invalid()
      target[field] = value
    }
    if (disk) {
      target.hasApiKey = 'hasApiKey' in input && input.hasApiKey === true
    } else if (input.apiKey === null) {
      target.hasApiKey = false
    } else if (typeof input.apiKey === 'string' && input.apiKey.trim()) {
      target.hasApiKey = true
    }
  }
  next.updatedAt = new Date().toISOString()
  return next
}

export async function openSettings(userData: string) {
  const file = join(userData, 'settings.json')
  let current = defaults()
  try {
    const saved = JSON.parse(await readFile(file, 'utf8')) as AppSettings
    current = merge(current, saved, true)
    if (typeof saved.updatedAt === 'string') current.updatedAt = saved.updatedAt
  } catch {
    // First launch or unreadable preferences: keep the system theme.
  }

  // Serialize read-modify-write so a menu click cannot overwrite an IPC patch.
  let pending = Promise.resolve()
  return {
    get: () => current,
    update(patch: UpdateSettingsRequest) {
      const operation = pending.then(async () => {
        const next = merge(current, patch)
        try {
          await writeFile(file + '.tmp', JSON.stringify(next), 'utf8')
          await rename(file + '.tmp', file)
        } catch {
          throw new RequestError({ code: 'STORAGE_ERROR', message: 'Cannot save settings' })
        }
        current = next
        return next
      })
      pending = operation.then(
        () => {},
        () => {},
      )
      return operation
    },
  }
}

export type Settings = Awaited<ReturnType<typeof openSettings>>
