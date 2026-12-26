import { readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { openSettings } from '../ipc/settings.ts'
import { createStorageSecretStore, type ProviderSecretStore } from './secrets.ts'
import { createClient, expectCode, fakeCipher, workspace } from './test-harness.ts'

const io = vi.hoisted(() => ({ writeFile: vi.fn(), rename: vi.fn(), readFile: vi.fn() }))

vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof import('node:fs/promises')>()
  return {
    ...fs,
    writeFile: io.writeFile.mockImplementation(fs.writeFile),
    rename: io.rename.mockImplementation(fs.rename),
    readFile: io.readFile.mockImplementation(fs.readFile),
  }
})

afterEach(() => {
  vi.useRealTimers()
  io.writeFile.mockClear()
  io.rename.mockClear()
  io.readFile.mockClear()
})

function observeStartupReconcile(store: ProviderSecretStore) {
  let startup: Promise<unknown> | undefined
  const wrapped: ProviderSecretStore = {
    ...store,
    reconcile: (settingsHash) => {
      const pending = store.reconcile(settingsHash)
      if (!startup) startup = pending
      return pending
    },
  }
  return {
    store: wrapped,
    async wait() {
      expect(startup).toBeDefined()
      await startup
    },
  }
}

async function diskState(dir: string) {
  const settingsFile = join(dir, 'settings.json')
  const disk = await readFile(settingsFile, 'utf8').catch(() => undefined)
  const tmpExists = await stat(settingsFile + '.tmp').then(
    () => true,
    () => false,
  )
  const db = new Database(join(dir, 'sova.db'), { readonly: true })
  try {
    const secrets = db
      .prepare<unknown[], { provider_id: string; encrypted_key: Buffer }>(
        'SELECT provider_id, encrypted_key FROM provider_secrets ORDER BY provider_id',
      )
      .all()
    const pending = db
      .prepare<unknown[], { settings_hash: string; ops_json: string }>(
        'SELECT settings_hash, ops_json FROM pending_secret_commits WHERE id = 1',
      )
      .all()
    return { disk, tmpExists, secrets, pending }
  } finally {
    db.close()
  }
}

describe('atomic settings restart recovery', () => {
  it('handles rename failure while the worker is unavailable and discards stale staging on restart', async () => {
    const dir = await workspace()
    const client = createClient(dir)
    const cipher = fakeCipher(true)
    const settings = await openSettings(dir, undefined, {
      cipher,
      secrets: createStorageSecretStore(client),
    })
    io.rename.mockImplementationOnce(async () => {
      await client.close()
      throw Object.assign(new Error('busy'), { code: 'EBUSY' })
    })
    await expectCode(
      () => settings.update({ theme: 'dark', providers: { deepseek: { apiKey: 'sk-lost' } } }),
      'STORAGE_ERROR',
    )
    const stale = await diskState(dir)
    expect(stale.disk).toBeUndefined()
    expect(stale.secrets).toEqual([])
    expect(stale.pending).toHaveLength(1)

    const restarted = createClient(dir)
    const observed = observeStartupReconcile(createStorageSecretStore(restarted))
    const reopened = await openSettings(dir, undefined, {
      cipher,
      secrets: observed.store,
    })
    await observed.wait()
    const reconciled = await diskState(dir)
    expect(reconciled.pending).toEqual([])
    expect(reconciled.secrets).toEqual([])
    expect((await reopened.get()).theme).toBe('system')
    expect((await reopened.get()).providers.deepseek.hasApiKey).toBe(false)
  })

  it('recovers a crash between rename and secret finalization on restart', async () => {
    const dir = await workspace()
    const client = createClient(dir)
    const cipher = fakeCipher(true)
    const applyTheme = vi.fn()
    const realStore = createStorageSecretStore(client)
    let armed = false
    const crashingStore: ProviderSecretStore = {
      ...realStore,
      stageCommit: async (settingsHash, commitId, ops) => {
        await realStore.stageCommit(settingsHash, commitId, ops)
        armed = true
      },
      finalizeCommit: async (settingsHash) => {
        if (armed) throw new Error('worker crashed')
        return realStore.finalizeCommit(settingsHash)
      },
      reconcile: async (settingsHash) => {
        if (armed) throw new Error('worker crashed')
        return realStore.reconcile(settingsHash)
      },
    }
    const settings = await openSettings(dir, applyTheme, {
      cipher,
      secrets: crashingStore,
    })
    await expectCode(
      () =>
        settings.update({
          theme: 'dark',
          providers: { deepseek: { apiKey: 'sk-crash', model: 'crash-model' } },
        }),
      'STORAGE_ERROR',
    )
    expect(applyTheme).toHaveBeenCalledWith('dark')
    expect(settings.getTheme()).toBe('dark')
    const crashed = await diskState(dir)
    expect(crashed.disk).toBeTruthy()
    expect(JSON.parse(crashed.disk!)).toMatchObject({
      theme: 'dark',
      providers: { deepseek: { model: 'crash-model' } },
    })
    expect(crashed.disk).not.toContain('sk-crash')
    expect(crashed.disk).not.toContain('"apiKey"')
    expect(crashed.secrets).toEqual([])
    expect(crashed.pending).toHaveLength(1)

    await client.close()
    const restarted = createClient(dir)
    const observed = observeStartupReconcile(createStorageSecretStore(restarted))
    const reopened = await openSettings(dir, undefined, {
      cipher,
      secrets: observed.store,
    })
    await observed.wait()
    const recovered = await diskState(dir)
    expect(recovered.pending).toEqual([])
    expect(recovered.secrets).toHaveLength(1)
    expect(recovered.secrets[0]!.provider_id).toBe('deepseek')
    expect(recovered.secrets[0]!.encrypted_key.toString('utf8')).not.toContain('sk-crash')
    expect(await reopened.getProviderApiKey('deepseek')).toBe('sk-crash')
    expect((await reopened.get()).providers.deepseek.hasApiKey).toBe(true)
    expect(await readFile(join(dir, 'settings.json'), 'utf8')).toBe(crashed.disk)
  })
})
