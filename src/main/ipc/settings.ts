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
  abortCommit: async () => {},
  hasPendingCommit: async () => false,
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
  const previousTime = Date.parse(current.updatedAt)
  const nextTime = Math.max(Date.now(), Number.isFinite(previousTime) ? previousTime + 1 : 0)
  next.updatedAt = new Date(nextTime).toISOString()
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

type DiskState =
  | { kind: 'readable'; hash: string }
  | { kind: 'missing' }
  | { kind: 'corrupt' }
  | { kind: 'unreadable' }

interface LoadedSettings {
  settings: AppSettings
  disk: DiskState
}

async function load(file: string): Promise<LoadedSettings> {
  let raw: string
  try {
    raw = await readFile(file, 'utf8')
  } catch (error) {
    if (hasCode(error, 'ENOENT')) {
      return { settings: defaults(), disk: { kind: 'missing' } }
    }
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
    return { settings: defaults(), disk: { kind: 'corrupt' } }
  }
  const settings = saved as AppSettings
  return {
    settings: { ...merge(defaults(), settings), updatedAt: settings.updatedAt },
    disk: { kind: 'readable', hash: sha256(raw) },
  }
}

function reconcileValue(disk: DiskState): string | null | undefined {
  if (disk.kind === 'readable') return disk.hash
  if (disk.kind === 'unreadable') return undefined
  return null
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
  let current: AppSettings
  let disk: DiskState
  let verifyDisk = false
  const unconfirmedProviders = new Set<ModelProviderPresetId>()
  let pendingCommitProviders = new Set<ModelProviderPresetId>()
  const REMOTE_PROVIDER_IDS: ModelProviderPresetId[] = ['deepseek', 'openai-compatible']

  function markRemoteUnconfirmed(providers: Iterable<ModelProviderPresetId>) {
    for (const providerId of providers) {
      if (providerId !== 'fake-agent') unconfirmedProviders.add(providerId)
    }
  }

  function markAllRemoteUnconfirmed() {
    for (const providerId of REMOTE_PROVIDER_IDS) unconfirmedProviders.add(providerId)
  }

  function markPendingOrAllUnconfirmed() {
    if (pendingCommitProviders.size > 0) markRemoteUnconfirmed(pendingCommitProviders)
    else markAllRemoteUnconfirmed()
  }

  function confirmRemoteProviders(providers: Iterable<ModelProviderPresetId>) {
    for (const providerId of providers) unconfirmedProviders.delete(providerId)
  }

  async function pendingProvidersForReconcile(): Promise<Set<ModelProviderPresetId>> {
    const affected = new Set<ModelProviderPresetId>()
    if (typeof secrets.pendingCommitProviders === 'function') {
      try {
        for (const id of await secrets.pendingCommitProviders()) {
          if (providerIds.includes(id as ModelProviderPresetId) && id !== 'fake-agent') {
            affected.add(id as ModelProviderPresetId)
          }
        }
      } catch {
        // Fall back to the in-memory tracker when the store cannot report pending providers.
      }
    }
    if (affected.size === 0) {
      for (const providerId of pendingCommitProviders) {
        if (providerId !== 'fake-agent') affected.add(providerId)
      }
    }
    return affected
  }

  try {
    const loaded = await load(file)
    current = loaded.settings
    disk = loaded.disk
  } catch {
    current = defaults()
    disk = { kind: 'unreadable' }
  }

  let tail: Promise<void> = Promise.resolve()

  function enqueue<T>(task: () => Promise<T> | T): Promise<T> {
    const run = tail.then(task)
    tail = run.then(
      () => undefined,
      () => undefined,
    )
    return run
  }

  function publish(next: AppSettings) {
    const previous = current.theme
    current = next
    if (next.theme !== previous) onThemeChange?.(next.theme)
  }

  async function recoverDisk(force = false): Promise<boolean> {
    if (!force && disk.kind !== 'unreadable') return true
    try {
      const reloaded = await load(file)
      publish(reloaded.settings)
      disk = reloaded.disk
      return true
    } catch {
      // Still unreadable (EACCES/EIO): caller must not reconcile or mutate staging rows.
      disk = { kind: 'unreadable' }
      return false
    }
  }

  type ReconcileOutcome = 'clean' | 'applied' | 'unconfirmed' | 'unavailable'

  async function reconcileDiskHash(hash: string | null): Promise<ReconcileOutcome> {
    let hadPending = false
    try {
      hadPending = await secrets.hasPendingCommit()
    } catch {
      markPendingOrAllUnconfirmed()
      return 'unconfirmed'
    }
    const affected = hadPending ? await pendingProvidersForReconcile() : undefined
    let reconciled = false
    try {
      reconciled = await secrets.reconcile(hash)
    } catch {
      if (affected && affected.size > 0) markRemoteUnconfirmed(affected)
      else markPendingOrAllUnconfirmed()
      return 'unconfirmed'
    }
    if (reconciled) {
      if (affected && affected.size > 0) confirmRemoteProviders(affected)
      else if (!hadPending && pendingCommitProviders.size > 0) {
        confirmRemoteProviders(pendingCommitProviders)
      }
      pendingCommitProviders = new Set()
      return 'applied'
    }
    if (hadPending) {
      // A staged commit exists for a different settings hash and was discarded:
      // its secret updates were never confirmed, so its providers stay fail-closed.
      if (affected && affected.size > 0) markRemoteUnconfirmed(affected)
      else markPendingOrAllUnconfirmed()
      pendingCommitProviders = new Set()
      return 'unconfirmed'
    }
    pendingCommitProviders = new Set()
    return 'clean'
  }

  async function reconcileCurrentDisk(): Promise<ReconcileOutcome> {
    const value = reconcileValue(disk)
    if (value === undefined) return 'unavailable'
    return reconcileDiskHash(value)
  }

  async function prepareRead(): Promise<boolean> {
    if (disk.kind === 'unreadable' || verifyDisk) {
      if (!(await recoverDisk(true))) return false
      verifyDisk = false
    }
    const outcome = await reconcileCurrentDisk()
    return outcome === 'clean' || outcome === 'applied'
  }

  if (disk.kind !== 'unreadable') {
    const value = reconcileValue(disk) ?? null
    const initial = enqueue(() => reconcileDiskHash(value))
    await Promise.race([initial.then(() => undefined, () => undefined), delay(1500)])
  }

  let draining = false

  function drain() {
    draining = true
    return (async () => {
      let observed: Promise<void>
      do {
        observed = tail
        await observed
      } while (observed !== tail)
    })()
  }

  return {
    getTheme() {
      return current.theme
    },
    get() {
      return enqueue(async () => {
        try {
          await prepareRead()
          return withApiKeyFlags(current, new Set(await secrets.list()))
        } catch (error) {
          if (error instanceof RequestError) throw error
          throw new RequestError({ code: 'STORAGE_ERROR', message: 'Cannot read API key status' })
        }
      })
    },
    update(patch: UpdateSettingsRequest) {
      if (draining) {
        return Promise.reject(
          new RequestError({ code: 'STORAGE_ERROR', message: 'Settings service is shutting down' }),
        )
      }
      return enqueue(async () => {
        const keyUpdates = validateKeyUpdates(patch, cipher)
        const ops: SecretCommitOperation[] = keyUpdates.map((update) => ({
          providerId: update.id,
          encryptedKey: update.value === null ? null : update.encrypted!,
        }))
        try {
          // Defaults are safe to display during I/O failure, never to overwrite unread data.
          if (!(await recoverDisk(true))) {
            throw new RequestError({ code: 'STORAGE_ERROR', message: 'Cannot read settings' })
          }
          verifyDisk = false
          // Never overwrite settings.json while a staged secret commit is unresolved or
          // failed to reconcile: changing its hash would discard pending secret updates.
          const reconcileOutcome = await reconcileCurrentDisk()
          if (reconcileOutcome !== 'clean' && reconcileOutcome !== 'applied') {
            throw new RequestError({
              code: 'STORAGE_ERROR',
              message: 'Cannot reconcile pending API key update',
            })
          }
          let pendingRemains = false
          try {
            pendingRemains = await secrets.hasPendingCommit()
          } catch {
            pendingRemains = true
          }
          if (pendingRemains) {
            throw new RequestError({
              code: 'STORAGE_ERROR',
              message: 'Cannot reconcile pending API key update',
            })
          }
          const beforeIds = new Set(await secrets.list())
          const next = merge(current, patch)
          const nextJson = JSON.stringify(next)
          const nextHash = sha256(nextJson)

          if (ops.length === 0) {
            await writeFile(tmpFile, nextJson, 'utf8')
            await rename(tmpFile, file)
            disk = { kind: 'readable', hash: nextHash }
            publish(next)
            return withApiKeyFlags(next, beforeIds)
          }

          const commitId = randomUUID()
          await writeFile(tmpFile, nextJson, 'utf8')
          try {
            await secrets.stageCommit(nextHash, commitId, ops)
            pendingCommitProviders = new Set(
              ops
                .map((op) => op.providerId)
                .filter((id): id is ModelProviderPresetId => id !== 'fake-agent'),
            )
          } catch (error) {
            pendingCommitProviders = new Set()
            await unlink(tmpFile).catch(() => {})
            throw error
          }
          try {
            // The single commit point: until rename succeeds provider_secrets is untouched.
            await rename(tmpFile, file)
          } catch (error) {
            await unlink(tmpFile).catch(() => {})
            try {
              await secrets.abortCommit(commitId)
            } catch {
              // A stale staging row is harmless; startup reconcile will discard it.
            }
            pendingCommitProviders = new Set()
            throw error
          }
          disk = { kind: 'readable', hash: nextHash }
          publish(next)
          let finalized = false
          try {
            finalized = await secrets.finalizeCommit(nextHash)
          } catch {
            finalized = false
          }
          if (!finalized) {
            // Fail closed immediately even if reconcile later throws or cannot confirm.
            markRemoteUnconfirmed(pendingCommitProviders)
            try {
              finalized = await secrets.reconcile(nextHash)
            } catch {
              finalized = false
            }
          }
          if (finalized) {
            confirmRemoteProviders(pendingCommitProviders)
            pendingCommitProviders = new Set()
          } else {
            markRemoteUnconfirmed(pendingCommitProviders)
            verifyDisk = true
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
    },
    drain,
    shutdown() {
      return drain()
    },
    getProviderApiKey(providerId: ModelProviderPresetId) {
      return enqueue(async () => {
        if (!providerIds.includes(providerId)) return undefined
        let encrypted: Buffer | undefined
        try {
          await prepareRead()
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
      })
    },
    /**
     * Atomically snapshots the active provider route and its decrypted API key inside one
     * serialized settings task, so a concurrent settings.update() can never pair a new
     * gateway configuration with a credential stored for an older configuration.
     */
    getActiveProviderAccess(): Promise<ProviderAccessSnapshot> {
      return enqueue(async () => {
        try {
          const consistent = await prepareRead()
          const active = current.activeProvider
          if (active !== 'fake-agent' && (!consistent || unconfirmedProviders.has(active))) {
            throw new RequestError({
              code: 'STORAGE_ERROR',
              message: 'Provider credentials are not verified',
            })
          }
          const secretIds =
            active === 'fake-agent' ? new Set<string>() : new Set(await secrets.list())
          let apiKey: string | undefined
          if (active !== 'fake-agent') {
            const encrypted = await secrets.get(active)
            if (encrypted) {
              try {
                apiKey = cipher.decryptString(Buffer.from(encrypted))
              } catch {
                throw new RequestError({ code: 'STORAGE_ERROR', message: 'Cannot decrypt API key' })
              }
            }
          }
          const provider = current.providers[active]
          const config: ModelProviderConfig = {
            id: active,
            label: provider.label,
            baseUrl: provider.baseUrl,
            model: provider.model,
            hasApiKey: secretIds.has(active),
          }
          return {
            activeProvider: active,
            config,
            ...(apiKey !== undefined ? { apiKey } : {}),
          }
        } catch (error) {
          if (error instanceof RequestError) throw error
          throw new RequestError({ code: 'STORAGE_ERROR', message: 'Cannot read provider access' })
        }
      })
    },
  }
}

export interface ProviderAccessSnapshot {
  activeProvider: ModelProviderPresetId
  config: ModelProviderConfig
  apiKey?: string
}

export type Settings = Awaited<ReturnType<typeof openSettings>>
