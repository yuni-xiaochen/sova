import { randomUUID } from 'node:crypto'
import { constants, copyFile, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type {
  AppSettings,
  ModelProviderConfig,
  ModelProviderPresetId,
  ThemeMode,
  UpdateSettingsRequest,
} from '../../shared/ipc.ts'
import type { ProviderSecretStore, SecretCipher } from '../storage/secrets.ts'
import { RequestError } from './result.ts'
import { providerIds, validSettings } from './validation.ts'

export interface SettingsDependencies {
  cipher: SecretCipher
  secrets: ProviderSecretStore
}

const unavailableCipher: SecretCipher = {
  isAvailable: () => false,
  encryptString: () => {
    throw new Error('Secret storage unavailable')
  },
  decryptString: () => {
    throw new Error('Secret storage unavailable')
  },
}

const emptySecrets: ProviderSecretStore = {
  list: async () => [],
  has: async () => false,
  get: async () => undefined,
  set: async () => {},
  delete: async () => {},
}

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

function merge(current: AppSettings, patch: UpdateSettingsRequest): AppSettings {
  const next = structuredClone(current)
  if (patch.theme !== undefined) next.theme = patch.theme
  if (patch.activeProvider !== undefined) next.activeProvider = patch.activeProvider
  for (const id of providerIds) {
    const input = patch.providers?.[id]
    if (!input) continue
    const target = next.providers[id]
    for (const field of ['label', 'baseUrl', 'model'] as const) {
      const value = input[field]
      if (value !== undefined) target[field] = value
    }
    // Persisted flags are never authoritative; responses derive them from provider_secrets.
    target.hasApiKey = false
  }
  next.updatedAt = new Date().toISOString()
  return next
}

function withApiKeyFlags(settings: AppSettings, secretIds: Set<string>): AppSettings {
  const next = structuredClone(settings)
  for (const id of providerIds) {
    next.providers[id].hasApiKey = secretIds.has(id)
  }
  return next
}

function hasCode(error: unknown, code: string) {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === code
}

async function backupCorrupt(file: string) {
  const backup = file + '.corrupt'
  try {
    await copyFile(file, backup, constants.COPYFILE_EXCL)
  } catch (error) {
    if (!hasCode(error, 'EEXIST')) throw error
    await copyFile(file, backup + '.' + randomUUID(), constants.COPYFILE_EXCL)
  }
  await unlink(file)
}

async function load(file: string): Promise<AppSettings> {
  let raw: string
  try {
    raw = await readFile(file, 'utf8')
  } catch (error) {
    if (hasCode(error, 'ENOENT')) return defaults()
    throw error
  }
  let saved: unknown
  try {
    saved = JSON.parse(raw)
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error
  }
  if (!validSettings(saved)) {
    await backupCorrupt(file)
    return defaults()
  }
  const settings = saved as AppSettings
  return { ...merge(defaults(), settings), updatedAt: settings.updatedAt }
}

interface KeyUpdate {
  id: ModelProviderPresetId
  value: string | null
  encrypted?: Buffer
}

function validateKeyUpdates(
  patch: UpdateSettingsRequest,
  cipher: SecretCipher,
): KeyUpdate[] {
  const updates: KeyUpdate[] = []
  for (const id of providerIds) {
    const input = patch.providers?.[id]
    if (!input || input.apiKey === undefined) continue
    const value = input.apiKey
    if (value === null) {
      updates.push({ id, value: null })
      continue
    }
    if (typeof value !== 'string' || value.trim().length === 0) {
      throw new RequestError({ code: 'INVALID_INPUT', message: 'API key cannot be empty' })
    }
    updates.push({ id, value })
  }
  if (!updates.some((update) => update.value !== null)) return updates
  let available = false
  try {
    available = cipher.isAvailable()
  } catch {
    available = false
  }
  if (!available) {
    throw new RequestError({
      code: 'STORAGE_ERROR',
      message: 'Secure key storage is unavailable',
    })
  }
  for (const update of updates) {
    if (update.value === null) continue
    try {
      const encrypted = cipher.encryptString(update.value)
      if (!encrypted || encrypted.length === 0) throw new Error('Empty ciphertext')
      update.encrypted = encrypted
    } catch {
      throw new RequestError({ code: 'STORAGE_ERROR', message: 'Cannot protect API key' })
    }
  }
  return updates
}

export async function openSettings(
  userData: string,
  onThemeChange?: (theme: ThemeMode) => void,
  dependencies?: Partial<SettingsDependencies>,
) {
  const file = join(userData, 'settings.json')
  const cipher = dependencies?.cipher ?? unavailableCipher
  const secrets = dependencies?.secrets ?? emptySecrets
  let readFailed = false
  let current = await load(file).catch(() => {
    readFailed = true
    return defaults()
  })

  function publish(next: AppSettings) {
    const previous = current.theme
    current = next
    if (next.theme !== previous) onThemeChange?.(next.theme)
  }

  let pending = Promise.resolve()
  return {
    async get() {
      await pending
      try {
        return withApiKeyFlags(current, new Set(await secrets.list()))
      } catch (error) {
        if (error instanceof RequestError) throw error
        throw new RequestError({ code: 'STORAGE_ERROR', message: 'Cannot read API key status' })
      }
    },
    update(patch: UpdateSettingsRequest) {
      const operation = pending.then(async () => {
        const keyUpdates = validateKeyUpdates(patch, cipher)
        try {
          // Defaults are safe to display during I/O failure, never to overwrite unread data.
          if (readFailed) {
            // The recovered snapshot remains authoritative even if the following write fails.
            publish(await load(file))
            readFailed = false
          }
          const next = merge(current, patch)
          const beforeIds = await secrets.list()
          const previous = new Map<string, Buffer | undefined>()
          for (const update of keyUpdates) {
            previous.set(update.id, await secrets.get(update.id))
          }
          try {
            for (const update of keyUpdates) {
              if (update.value === null) await secrets.delete(update.id)
              else await secrets.set(update.id, update.encrypted ?? Buffer.alloc(0))
            }
            await writeFile(file + '.tmp', JSON.stringify(next), 'utf8')
            await rename(file + '.tmp', file)
          } catch (error) {
            for (const update of keyUpdates) {
              const old = previous.get(update.id)
              try {
                if (old === undefined) await secrets.delete(update.id)
                else await secrets.set(update.id, old)
              } catch {
                // Best-effort rollback; keep the original failure.
              }
            }
            throw error
          }
          publish(next)
          const secretIds = new Set(beforeIds)
          for (const update of keyUpdates) {
            if (update.value === null) secretIds.delete(update.id)
            else secretIds.add(update.id)
          }
          return withApiKeyFlags(next, secretIds)
        } catch (error) {
          if (error instanceof RequestError) throw error
          throw new RequestError({ code: 'STORAGE_ERROR', message: 'Cannot save settings' })
        }
      })
      pending = operation.then(
        () => {},
        () => {},
      )
      return operation
    },
    async getProviderApiKey(providerId: ModelProviderPresetId) {
      await pending
      if (!providerIds.includes(providerId)) return undefined
      let encrypted: Buffer | undefined
      try {
        encrypted = await secrets.get(providerId)
      } catch {
        throw new RequestError({ code: 'STORAGE_ERROR', message: 'Cannot read API key' })
      }
      if (!encrypted) return undefined
      try {
        return cipher.decryptString(Buffer.from(encrypted))
      } catch {
        throw new RequestError({ code: 'STORAGE_ERROR', message: 'Cannot decrypt API key' })
      }
    },
  }
}

export type Settings = Awaited<ReturnType<typeof openSettings>>
