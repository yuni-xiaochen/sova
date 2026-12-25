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
import { RequestError } from './result.ts'
import { providerIds, validSettings } from './validation.ts'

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
    // M0.1 has no credential store, including for legacy files with a stale flag.
    target.hasApiKey = false
  }
  next.updatedAt = new Date().toISOString()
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

export async function openSettings(userData: string, onThemeChange?: (theme: ThemeMode) => void) {
  const file = join(userData, 'settings.json')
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
      return current
    },
    update(patch: UpdateSettingsRequest) {
      const operation = pending.then(async () => {
        if (providerIds.some((id) => typeof patch.providers?.[id]?.apiKey === 'string')) {
          throw new RequestError({
            code: 'INTERNAL_ERROR',
            message: 'API key storage is scheduled for M0.4',
            details: { milestone: 'M0.4' },
          })
        }
        try {
          // Defaults are safe to display during I/O failure, never to overwrite unread data.
          if (readFailed) {
            // The recovered snapshot remains authoritative even if the following write fails.
            publish(await load(file))
            readFailed = false
          }
          const next = merge(current, patch)
          await writeFile(file + '.tmp', JSON.stringify(next), 'utf8')
          await rename(file + '.tmp', file)
          publish(next)
          return next
        } catch {
          throw new RequestError({ code: 'STORAGE_ERROR', message: 'Cannot save settings' })
        }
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
