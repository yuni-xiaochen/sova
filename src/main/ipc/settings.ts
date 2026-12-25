import { createHash, randomUUID } from 'node:crypto'
import { constants, copyFile, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type {
  AppSettings,
  ModelProviderConfig,
  ModelProviderPresetId,
  ThemeMode,
  UpdateSettingsRequest,
} from '../../shared/ipc.ts'
import type {
  ProviderSecretStore,
  SecretCipher,
  SecretCommitOperation,
} from '../storage/secrets.ts'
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
  stageCommit: async () => {},
  finalizeCommit: async () => true,
  reconcile: async () => false,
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

function sha256(text: string) {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

function delay(ms: number) {
  return new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms)
    timer.unref?.()
  })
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

interface LoadedSettings {
  settings: AppSettings
  hash: string | null
}

async function load(file: string): Promise<LoadedSettings> {
  let raw: string
  try {
    raw = await readFile(file, 'utf8')
  } catch (error) {
    if (hasCode(error, 'ENOENT')) return { settings: defaults(), hash: null }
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
    return { settings: defaults(), hash: null }
  }
  const settings = saved as AppSettings
  return {
    settings: { ...merge(defaults(), settings), updatedAt: settings.updatedAt },
    hash: sha256(raw),
  }
}

interface KeyUpdate {
  id: ModelProviderPresetId
  value: string | null
  encrypted?: Buffer
}

function validateKeyUpdates(patch: UpdateSettingsRequest, cipher: SecretCipher): KeyUpdate[] {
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
  const tmpFile = file + '.tmp'
  const cipher = dependencies?.cipher ?? unavailableCipher
  const secrets = dependencies?.secrets ?? emptySecrets
  let readFailed = false
  const initial = await load(file).catch(() => {
    readFailed = true
    return { settings: defaults(), hash: null }
  })
  let current = initial.settings
  let diskHash = initial.hash

  if (!readFailed) {
    await Promise.race([
      Promise.resolve()
        .then(() => secrets.reconcile(diskHash))
        .catch(() => false),
      delay(400),
    ])
  }

  function publish(next: AppSettings) {
    const previous = current.theme
    current = next
    if (next.theme !== previous) onThemeChange?.(next.theme)
  }

  let pending = Promise.resolve()
  let draining = false
  let drainPromise: Promise<void> | undefined

  function drain() {
    draining = true
    drainPromise ??= pending.then(
      () => {},
      () => {},
    )
    return drainPromise
  }

  return {
    getTheme() {
      return current.theme
    },
    async get() {
      await pending
      try {
        await secrets.reconcile(diskHash)
        return withApiKeyFlags(current, new Set(await secrets.list()))
      } catch (error) {
        if (error instanceof RequestError) throw error
        throw new RequestError({ code: 'STORAGE_ERROR', message: 'Cannot read API key status' })
      }
    },
    update(patch: UpdateSettingsRequest) {
      if (draining) {
        return Promise.reject(
          new RequestError({ code: 'STORAGE_ERROR', message: 'Settings service is shutting down' }),
        )
      }
      const operation = pending.then(async () => {
        const keyUpdates = validateKeyUpdates(patch, cipher)
        const ops: SecretCommitOperation[] = keyUpdates.map((update) => ({
          providerId: update.id,
          encryptedKey: update.value === null ? null : update.encrypted!,
        }))
        try {
          // Defaults are safe to display during I/O failure, never to overwrite unread data.
          if (readFailed) {
            const reloaded = await load(file)
            publish(reloaded.settings)
            diskHash = reloaded.hash
            readFailed = false
          }
          // Replay or discard a prior staged secret commit before any new write.
          await secrets.reconcile(diskHash)
          const beforeIds = new Set(await secrets.list())
          const next = merge(current, patch)
          const nextJson = JSON.stringify(next)
          const nextHash = sha256(nextJson)

          if (ops.length === 0) {
            await writeFile(tmpFile, nextJson, 'utf8')
            await rename(tmpFile, file)
            diskHash = nextHash
            publish(next)
            return withApiKeyFlags(next, beforeIds)
          }

          await writeFile(tmpFile, nextJson, 'utf8')
          try {
            await secrets.stageCommit(nextHash, ops)
          } catch (error) {
            await unlink(tmpFile).catch(() => {})
            throw error
          }
          try {
            // The single commit point: until rename succeeds provider_secrets is untouched.
            await rename(tmpFile, file)
          } catch (error) {
            await unlink(tmpFile).catch(() => {})
            try {
              await secrets.reconcile(diskHash)
            } catch {
              // A stale staging row is harmless; startup reconcile will discard it.
            }
            throw error
          }
          diskHash = nextHash
          publish(next)
          let finalized = false
          try {
            finalized = await secrets.finalizeCommit(nextHash)
          } catch {
            finalized = false
          }
          if (!finalized) {
            try {
              finalized = await secrets.reconcile(nextHash)
            } catch {
              finalized = false
            }
          }
          if (!finalized) {
            throw new RequestError({
              code: 'STORAGE_ERROR',
              message: 'Cannot finalize API key update',
            })
          }
          const secretIds = new Set(beforeIds)
          for (const op of ops) {
            if (op.encryptedKey === null) secretIds.delete(op.providerId)
            else secretIds.add(op.providerId)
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
    drain,
    shutdown() {
      return drain()
    },
    async getProviderApiKey(providerId: ModelProviderPresetId) {
      await pending
      if (!providerIds.includes(providerId)) return undefined
      let encrypted: Buffer | undefined
      try {
        await secrets.reconcile(diskHash)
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
