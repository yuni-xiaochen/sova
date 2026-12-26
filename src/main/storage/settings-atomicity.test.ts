import { readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { openSettings } from '../ipc/settings.ts'
import { StorageRepository } from './repository.ts'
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

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

function repositorySecretStore(repository: StorageRepository): ProviderSecretStore {
  return {
    list: async () => repository.listProviderSecrets(),
    has: async (providerId) => repository.hasProviderSecret(providerId),
    get: async (providerId) => repository.getProviderSecret(providerId),
    set: async (providerId, encrypted) => repository.setProviderSecret(providerId, encrypted),
    delete: async (providerId) => repository.deleteProviderSecret(providerId),
    stageCommit: async (settingsHash, commitId, ops) =>
      repository.stageSecretCommit(settingsHash, commitId, ops),
    abortCommit: async (commitId) => repository.abortPendingSecretCommit(commitId),
    hasPendingCommit: async () => repository.hasPendingSecretCommit(),
    pendingCommitProviders: async () => repository.pendingSecretCommitProviders(),
    finalizeCommit: async (settingsHash) => repository.finalizePendingSecretCommit(settingsHash),
    reconcile: async (settingsHash) => repository.reconcilePendingSecrets(settingsHash),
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

describe('atomic settings and secret commit staging', () => {
  it('leaves JSON, SQLite secrets and memory untouched when writing the temporary file fails', async () => {
    const dir = await workspace()
    const client = createClient(dir)
    const cipher = fakeCipher(true)
    const applyTheme = vi.fn()
    const settings = await openSettings(dir, applyTheme, {
      cipher,
      secrets: createStorageSecretStore(client),
    })
    io.writeFile.mockRejectedValueOnce(Object.assign(new Error('disk full'), { code: 'ENOSPC' }))
    await expectCode(
      () =>
        settings.update({
          theme: 'dark',
          providers: { deepseek: { apiKey: 'sk-write-fail', model: 'chat' } },
        }),
      'STORAGE_ERROR',
    )
    const state = await diskState(dir)
    expect(state.disk).toBeUndefined()
    expect(state.tmpExists).toBe(false)
    expect(state.secrets).toEqual([])
    expect(state.pending).toEqual([])
    expect(settings.getTheme()).toBe('system')
    expect(applyTheme).not.toHaveBeenCalled()
    expect(await settings.getProviderApiKey('deepseek')).toBeUndefined()
  })

  it('never partially commits multiple providers when rename fails', async () => {
    const dir = await workspace()
    const client = createClient(dir)
    const cipher = fakeCipher(true)
    const applyTheme = vi.fn()
    const settings = await openSettings(dir, applyTheme, {
      cipher,
      secrets: createStorageSecretStore(client),
    })
    await settings.update({
      theme: 'dark',
      providers: { deepseek: { model: 'old-model' } },
    })
    const baseline = await diskState(dir)
    applyTheme.mockClear()
    io.rename.mockRejectedValueOnce(Object.assign(new Error('busy'), { code: 'EBUSY' }))
    await expectCode(
      () =>
        settings.update({
          theme: 'light',
          providers: {
            deepseek: { apiKey: 'sk-deepseek', model: 'new-model' },
            'openai-compatible': { apiKey: 'sk-openai', model: 'gpt' },
          },
        }),
      'STORAGE_ERROR',
    )
    const after = await diskState(dir)
    expect(after.disk).toBe(baseline.disk)
    expect(after.tmpExists).toBe(false)
    expect(after.secrets).toEqual([])
    expect(after.pending).toEqual([])
    expect(settings.getTheme()).toBe('dark')
    expect(applyTheme).not.toHaveBeenCalled()
    const current = await settings.get()
    expect(current.theme).toBe('dark')
    expect(current.providers.deepseek).toMatchObject({ model: 'old-model', hasApiKey: false })
    expect(current.providers['openai-compatible']).toMatchObject({ model: '', hasApiKey: false })
  })


  it('drains in-flight settings writes, rejects new writes while draining and preserves all state', async () => {
    const dir = await workspace()
    const client = createClient(dir)
    const cipher = fakeCipher(true)
    const settings = await openSettings(dir, undefined, {
      cipher,
      secrets: createStorageSecretStore(client),
    })
    const started = deferred()
    const gate = deferred()
    const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
    io.writeFile.mockImplementationOnce(async (...args: Parameters<typeof actual.writeFile>) => {
      started.resolve()
      await gate.promise
      return actual.writeFile(...args)
    })
    const pending = settings.update({
      theme: 'dark',
      providers: { deepseek: { apiKey: 'sk-drain' } },
    })
    await started.promise
    const drained = settings.drain()
    await expectCode(() => settings.update({ theme: 'light' }), 'STORAGE_ERROR')
    gate.resolve()
    const result = await pending
    await drained
    expect(result).toMatchObject({
      theme: 'dark',
      providers: { deepseek: { hasApiKey: true } },
    })
    const state = await diskState(dir)
    expect(JSON.parse(state.disk!)).toMatchObject({ theme: 'dark' })
    expect(state.disk).not.toContain('sk-drain')
    expect(state.secrets).toHaveLength(1)
    expect(state.pending).toEqual([])
    expect(await settings.getProviderApiKey('deepseek')).toBe('sk-drain')
    await expectCode(() => settings.update({ theme: 'light' }), 'STORAGE_ERROR')
  })

  it('keeps the previous secret when a same-millisecond key-only rename fails', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'))
    const dir = await workspace()
    const client = createClient(dir)
    const cipher = fakeCipher(true)
    const settings = await openSettings(dir, undefined, {
      cipher,
      secrets: createStorageSecretStore(client),
    })
    await settings.update({ providers: { deepseek: { apiKey: 'sk-first' } } })
    const first = await diskState(dir)
    expect(first.pending).toEqual([])
    expect(first.secrets).toHaveLength(1)
    const firstDisk = first.disk

    io.rename.mockRejectedValueOnce(Object.assign(new Error('busy'), { code: 'EBUSY' }))
    await expectCode(
      () => settings.update({ providers: { deepseek: { apiKey: 'sk-second' } } }),
      'STORAGE_ERROR',
    )
    const after = await diskState(dir)
    expect(after.disk).toBe(firstDisk)
    expect(after.pending).toEqual([])
    expect(after.secrets).toHaveLength(1)
    expect(after.secrets[0]!.encrypted_key).toEqual(first.secrets[0]!.encrypted_key)
    expect(await settings.getProviderApiKey('deepseek')).toBe('sk-first')
    const current = await settings.get()
    expect(current.providers.deepseek.hasApiKey).toBe(true)
  })

  it('does not delete pending secret commits while settings.json is unreadable', async () => {
    const dir = await workspace()
    const client = createClient(dir)
    const cipher = fakeCipher(true)
    const realStore = createStorageSecretStore(client)
    let armed = false
    let broken = true
    const crashingStore: ProviderSecretStore = {
      ...realStore,
      stageCommit: async (settingsHash, commitId, ops) => {
        await realStore.stageCommit(settingsHash, commitId, ops)
        armed = true
      },
      finalizeCommit: async (settingsHash) => {
        if (armed && broken) throw new Error('worker crashed')
        return realStore.finalizeCommit(settingsHash)
      },
      reconcile: async (settingsHash) => {
        if (armed && broken) throw new Error('worker crashed')
        return realStore.reconcile(settingsHash)
      },
    }
    const settings = await openSettings(dir, undefined, {
      cipher,
      secrets: crashingStore,
    })
    await expectCode(
      () =>
        settings.update({
          theme: 'dark',
          providers: { deepseek: { apiKey: 'sk-unreadable', model: 'new-model' } },
        }),
      'STORAGE_ERROR',
    )
    const crashed = await diskState(dir)
    expect(crashed.pending).toHaveLength(1)
    expect(crashed.secrets).toEqual([])

    io.readFile.mockRejectedValueOnce(Object.assign(new Error('io'), { code: 'EIO' }))
    expect((await settings.get()).providers.deepseek.hasApiKey).toBe(false)
    expect((await diskState(dir)).pending).toHaveLength(1)

    io.readFile.mockRejectedValueOnce(Object.assign(new Error('denied'), { code: 'EACCES' }))
    expect(await settings.getProviderApiKey('deepseek')).toBeUndefined()
    expect((await diskState(dir)).pending).toHaveLength(1)
    expect((await diskState(dir)).secrets).toEqual([])

    broken = false
    const recovered = await settings.get()
    expect(recovered.providers.deepseek.hasApiKey).toBe(true)
    expect(await settings.getProviderApiKey('deepseek')).toBe('sk-unreadable')
    const applied = await diskState(dir)
    expect(applied.pending).toEqual([])
    expect(applied.secrets).toHaveLength(1)
    expect(await readFile(join(dir, 'settings.json'), 'utf8')).toBe(crashed.disk)
  })

  it('serializes disk recovery reads ahead of concurrent secret updates', async () => {
    const dir = await workspace()
    const client = createClient(dir)
    const cipher = fakeCipher(true)
    const realStore = createStorageSecretStore(client)
    let armed = false
    let broken = true
    const order: string[] = []
    const trackingStore: ProviderSecretStore = {
      ...realStore,
      stageCommit: async (settingsHash, commitId, ops) => {
        order.push('stage')
        await realStore.stageCommit(settingsHash, commitId, ops)
        armed = true
      },
      finalizeCommit: async (settingsHash) => {
        order.push('finalize')
        if (armed && broken) throw new Error('worker crashed')
        return realStore.finalizeCommit(settingsHash)
      },
      reconcile: async (settingsHash) => {
        order.push('reconcile')
        if (armed && broken) throw new Error('worker crashed')
        return realStore.reconcile(settingsHash)
      },
    }
    const settings = await openSettings(dir, undefined, {
      cipher,
      secrets: trackingStore,
    })
    await expectCode(
      () => settings.update({ providers: { deepseek: { apiKey: 'sk-a' } } }),
      'STORAGE_ERROR',
    )
    expect((await diskState(dir)).pending).toHaveLength(1)
    broken = false

    const readStarted = deferred()
    const readGate = deferred()
    const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
    io.readFile.mockImplementationOnce(async (...args: Parameters<typeof actual.readFile>) => {
      readStarted.resolve()
      await readGate.promise
      return actual.readFile(...args)
    })
    const getPromise = settings.get()
    await readStarted.promise
    const writesBefore = io.writeFile.mock.calls.length
    order.length = 0
    let updateDone = false
    const updatePromise = settings
      .update({ providers: { deepseek: { apiKey: 'sk-b' } } })
      .then((result) => {
        updateDone = true
        return result
      })
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(updateDone).toBe(false)
    expect(io.writeFile.mock.calls.length).toBe(writesBefore)
    expect(order).toEqual([])

    readGate.resolve()
    const recoveredA = await getPromise
    expect(recoveredA.providers.deepseek.hasApiKey).toBe(true)
    const resultB = await updatePromise
    expect(resultB.providers.deepseek.hasApiKey).toBe(true)
    expect(order[0]).toBe('reconcile')
    expect(order.indexOf('stage')).toBeGreaterThan(0)
    expect(order.indexOf('finalize')).toBeGreaterThan(order.indexOf('stage'))

    const finalState = await diskState(dir)
    expect(finalState.pending).toEqual([])
    expect(finalState.secrets).toHaveLength(1)
    expect(finalState.disk).not.toContain('"apiKey"')
    expect(await settings.getProviderApiKey('deepseek')).toBe('sk-b')
    expect((await settings.get()).providers.deepseek.hasApiKey).toBe(true)
  })

  it('recovers readable disk settings on get even without pending secret commits', async () => {
    const dir = await workspace()
    const writer = await openSettings(dir)
    await writer.update({
      theme: 'dark',
      providers: { deepseek: { model: 'disk-model' } },
    })
    io.readFile.mockRejectedValueOnce(Object.assign(new Error('denied'), { code: 'EACCES' }))
    const settings = await openSettings(dir)
    expect(settings.getTheme()).toBe('system')
    const snapshot = await settings.get()
    expect(snapshot.theme).toBe('dark')
    expect(snapshot.providers.deepseek.model).toBe('disk-model')
    expect(settings.getTheme()).toBe('dark')
  })

  it('waits on a second drain for delayed reads queued after the first drain', async () => {
    const dir = await workspace()
    const client = createClient(dir)
    const cipher = fakeCipher(true)
    const realStore = createStorageSecretStore(client)
    const started = deferred()
    const gate = deferred()
    let arm = false
    const wrapped: ProviderSecretStore = {
      ...realStore,
      list: async () => {
        if (arm) {
          arm = false
          started.resolve()
          await gate.promise
        }
        return realStore.list()
      },
    }
    const settings = await openSettings(dir, undefined, { cipher, secrets: wrapped })
    await settings.drain()
    arm = true
    let getDone = false
    const getPromise = settings.get().then((result) => {
      getDone = true
      return result
    })
    await started.promise
    let secondDrainDone = false
    const secondDrain = settings.drain().then(() => {
      secondDrainDone = true
    })
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(getDone).toBe(false)
    expect(secondDrainDone).toBe(false)
    gate.resolve()
    await getPromise
    await secondDrain
    expect(getDone).toBe(true)
    expect(secondDrainDone).toBe(true)
  })

  it('fails closed for remote provider access until a failed secret commit is verified', async () => {
    const dir = await workspace()
    const client = createClient(dir)
    const cipher = fakeCipher(true)
    const realStore = createStorageSecretStore(client)
    let armed = false
    let broken = true
    const crashingStore: ProviderSecretStore = {
      ...realStore,
      stageCommit: async (settingsHash, commitId, ops) => {
        await realStore.stageCommit(settingsHash, commitId, ops)
        armed = true
      },
      finalizeCommit: async (settingsHash) => {
        if (armed && broken) throw new Error('worker crashed')
        return realStore.finalizeCommit(settingsHash)
      },
      reconcile: async (settingsHash) => {
        if (armed && broken) throw new Error('worker crashed')
        return realStore.reconcile(settingsHash)
      },
    }
    const settings = await openSettings(dir, undefined, { cipher, secrets: crashingStore })
    await expectCode(
      () =>
        settings.update({
          activeProvider: 'deepseek',
          providers: {
            deepseek: {
              apiKey: 'sk-new-key',
              baseUrl: 'http://new.example/v1',
              model: 'new-model',
            },
          },
        }),
      'STORAGE_ERROR',
    )
    io.readFile.mockRejectedValueOnce(Object.assign(new Error('denied'), { code: 'EACCES' }))
    await expectCode(() => settings.getActiveProviderAccess(), 'STORAGE_ERROR')

    broken = false
    const recovered = await settings.getActiveProviderAccess()
    expect(recovered).toMatchObject({
      activeProvider: 'deepseek',
      apiKey: 'sk-new-key',
      config: { baseUrl: 'http://new.example/v1', model: 'new-model', hasApiKey: true },
    })
  })

  it('fails closed when a staged secret commit cannot reconcile against readable settings', async () => {
    const dir = await workspace()
    const client = createClient(dir)
    const cipher = fakeCipher(true)
    const realStore = createStorageSecretStore(client)
    let armed = false
    let broken = true
    const crashingStore: ProviderSecretStore = {
      ...realStore,
      stageCommit: async (settingsHash, commitId, ops) => {
        await realStore.stageCommit(settingsHash, commitId, ops)
        armed = true
      },
      finalizeCommit: async (settingsHash) => {
        if (armed && broken) throw new Error('worker crashed')
        return realStore.finalizeCommit(settingsHash)
      },
      reconcile: async (settingsHash) => {
        if (armed && broken) throw new Error('worker crashed')
        return realStore.reconcile(settingsHash)
      },
    }
    const settings = await openSettings(dir, undefined, { cipher, secrets: crashingStore })
    await expectCode(
      () =>
        settings.update({
          activeProvider: 'openai-compatible',
          providers: { 'openai-compatible': { apiKey: 'sk-mismatch', model: 'm' } },
        }),
      'STORAGE_ERROR',
    )
    const db = new Database(join(dir, 'sova.db'))
    try {
      db.prepare('UPDATE pending_secret_commits SET settings_hash = ? WHERE id = 1').run('mismatch')
    } finally {
      db.close()
    }
    broken = false
    await expectCode(() => settings.getActiveProviderAccess(), 'STORAGE_ERROR')
    // A subsequent call still refuses because verification could not be confirmed.
    await expectCode(() => settings.getActiveProviderAccess(), 'STORAGE_ERROR')
  })

  it('keeps local fake-agent access available while a remote secret commit is unverified', async () => {
    const dir = await workspace()
    const client = createClient(dir)
    const cipher = fakeCipher(true)
    const realStore = createStorageSecretStore(client)
    let armed = false
    let broken = true
    const crashingStore: ProviderSecretStore = {
      ...realStore,
      stageCommit: async (settingsHash, commitId, ops) => {
        await realStore.stageCommit(settingsHash, commitId, ops)
        armed = true
      },
      finalizeCommit: async (settingsHash) => {
        if (armed && broken) throw new Error('worker crashed')
        return realStore.finalizeCommit(settingsHash)
      },
      reconcile: async (settingsHash) => {
        if (armed && broken) throw new Error('worker crashed')
        return realStore.reconcile(settingsHash)
      },
    }
    const settings = await openSettings(dir, undefined, { cipher, secrets: crashingStore })
    await expectCode(
      () =>
        settings.update({
          activeProvider: 'fake-agent',
          providers: { deepseek: { apiKey: 'sk-unused' } },
        }),
      'STORAGE_ERROR',
    )
    io.readFile.mockRejectedValueOnce(Object.assign(new Error('denied'), { code: 'EACCES' }))
    const access = await settings.getActiveProviderAccess()
    expect(access.activeProvider).toBe('fake-agent')
    expect('apiKey' in access).toBe(false)
  })

  it('keeps remote provider access fail-closed after a mismatched pending commit and recovers after a fresh commit', async () => {
    const dir = await workspace()
    const client = createClient(dir)
    const cipher = fakeCipher(true)
    const realStore = createStorageSecretStore(client)
    let armed = false
    let broken = true
    const crashingStore: ProviderSecretStore = {
      ...realStore,
      stageCommit: async (settingsHash, commitId, ops) => {
        await realStore.stageCommit(settingsHash, commitId, ops)
        armed = true
      },
      finalizeCommit: async (settingsHash) => {
        if (armed && broken) throw new Error('worker crashed')
        return realStore.finalizeCommit(settingsHash)
      },
      reconcile: async (settingsHash) => {
        if (armed && broken) throw new Error('worker crashed')
        return realStore.reconcile(settingsHash)
      },
    }
    const settings = await openSettings(dir, undefined, { cipher, secrets: crashingStore })
    await expectCode(
      () =>
        settings.update({
          activeProvider: 'deepseek',
          providers: {
            deepseek: {
              apiKey: 'sk-unconfirmed',
              baseUrl: 'http://new.example/v1',
              model: 'new-model',
            },
          },
        }),
      'STORAGE_ERROR',
    )
    const crashed = await diskState(dir)
    const db = new Database(join(dir, 'sova.db'))
    try {
      db.prepare('UPDATE pending_secret_commits SET settings_hash = ? WHERE id = 1').run('mismatch')
    } finally {
      db.close()
    }
    broken = false
    await expectCode(() => settings.update({ theme: 'dark' }), 'STORAGE_ERROR')
    expect(settings.getTheme()).toBe('system')
    expect((await diskState(dir)).disk).toBe(crashed.disk)
    await expectCode(() => settings.getActiveProviderAccess(), 'STORAGE_ERROR')

    await settings.update({ providers: { deepseek: { apiKey: 'sk-recovered' } } })
    const recovered = await settings.getActiveProviderAccess()
    expect(recovered).toMatchObject({
      activeProvider: 'deepseek',
      apiKey: 'sk-recovered',
      config: {
        baseUrl: 'http://new.example/v1',
        model: 'new-model',
        hasApiKey: true,
      },
    })
  })

  it('keeps settings.json untouched when pending secret reconciliation fails under a read-only database', async () => {
    const dir = await workspace()
    const repository = new StorageRepository(join(dir, 'sova.db'))
    const cipher = fakeCipher(true)
    const realStore = repositorySecretStore(repository)
    const db = (repository as unknown as { db: Database.Database }).db
    let armed = false
    let crashNext = false
    const crashingStore: ProviderSecretStore = {
      ...realStore,
      stageCommit: async (settingsHash, commitId, ops) => {
        await realStore.stageCommit(settingsHash, commitId, ops)
        if (crashNext) armed = true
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
    try {
      const settings = await openSettings(dir, undefined, { cipher, secrets: crashingStore })
      await settings.update({
        activeProvider: 'deepseek',
        providers: {
          deepseek: {
            apiKey: 'sk-old-key',
            baseUrl: 'http://old.example/v1',
            model: 'old-model',
          },
        },
      })
      crashNext = true
      await expectCode(
        () =>
          settings.update({
            theme: 'dark',
            providers: {
              deepseek: {
                apiKey: 'sk-new-key',
                baseUrl: 'http://new.example/v1',
                model: 'new-model',
              },
            },
          }),
        'STORAGE_ERROR',
      )
      const crashed = await diskState(dir)
      expect(crashed.pending).toHaveLength(1)
      expect(crashed.secrets).toHaveLength(1)
      expect(cipher.decryptString(crashed.secrets[0]!.encrypted_key)).toBe('sk-old-key')

      armed = false
      db.pragma('query_only = ON')
      await expectCode(() => settings.update({ theme: 'light' }), 'STORAGE_ERROR')
      const blocked = await diskState(dir)
      expect(blocked.disk).toBe(crashed.disk)
      expect(blocked.pending).toHaveLength(1)
      expect(blocked.tmpExists).toBe(false)
      expect(cipher.decryptString(blocked.secrets[0]!.encrypted_key)).toBe('sk-old-key')
      db.pragma('query_only = OFF')
    } finally {
      try {
        db.pragma('query_only = OFF')
      } catch {}
      repository.close()
    }

    const restartedRepository = new StorageRepository(join(dir, 'sova.db'))
    try {
      const restarted = await openSettings(dir, undefined, {
        cipher,
        secrets: repositorySecretStore(restartedRepository),
      })
      const access = await restarted.getActiveProviderAccess()
      expect(access).toMatchObject({
        activeProvider: 'deepseek',
        apiKey: 'sk-new-key',
        config: {
          baseUrl: 'http://new.example/v1',
          model: 'new-model',
          hasApiKey: true,
        },
      })
      const recovered = await diskState(dir)
      expect(recovered.pending).toEqual([])
      expect(cipher.decryptString(recovered.secrets[0]!.encrypted_key)).toBe('sk-new-key')
    } finally {
      restartedRepository.close()
    }
  })

  it('recovering provider B pending commit does not clear unconfirmed protection for provider A', async () => {
    const dir = await workspace()
    const client = createClient(dir)
    const cipher = fakeCipher(true)
    const realStore = createStorageSecretStore(client)
    let armed = false
    let broken = true
    const crashingStore: ProviderSecretStore = {
      ...realStore,
      stageCommit: async (settingsHash, commitId, ops) => {
        await realStore.stageCommit(settingsHash, commitId, ops)
        armed = true
      },
      finalizeCommit: async (settingsHash) => {
        if (armed && broken) throw new Error('worker crashed')
        return realStore.finalizeCommit(settingsHash)
      },
      reconcile: async (settingsHash) => {
        if (armed && broken) throw new Error('worker crashed')
        return realStore.reconcile(settingsHash)
      },
    }
    const settings = await openSettings(dir, undefined, { cipher, secrets: crashingStore })
    await expectCode(
      () =>
        settings.update({
          activeProvider: 'deepseek',
          providers: {
            deepseek: {
              apiKey: 'sk-a-failed',
              baseUrl: 'http://a.example/v1',
              model: 'a-model',
            },
          },
        }),
      'STORAGE_ERROR',
    )
    const db = new Database(join(dir, 'sova.db'))
    try {
      expect(
        db.prepare<unknown[], { count: number }>('SELECT COUNT(*) AS count FROM pending_secret_commits').get()!.count,
      ).toBe(1)
      db.prepare('UPDATE pending_secret_commits SET settings_hash = ? WHERE id = 1').run('mismatch-a')
    } finally {
      db.close()
    }
    broken = false
    await expectCode(() => settings.update({ theme: 'dark' }), 'STORAGE_ERROR')
    await expectCode(() => settings.getActiveProviderAccess(), 'STORAGE_ERROR')

    armed = false
    broken = true
    await expectCode(
      () =>
        settings.update({
          providers: {
            'openai-compatible': {
              apiKey: 'sk-b-recovered',
              baseUrl: 'http://b.example/v1',
              model: 'b-model',
            },
          },
        }),
      'STORAGE_ERROR',
    )
    expect((await diskState(dir)).pending).toHaveLength(1)

    broken = false
    await expectCode(() => settings.getActiveProviderAccess(), 'STORAGE_ERROR')
    await settings.update({ activeProvider: 'openai-compatible' })
    const access = await settings.getActiveProviderAccess()
    expect(access).toMatchObject({
      activeProvider: 'openai-compatible',
      apiKey: 'sk-b-recovered',
      config: {
        baseUrl: 'http://b.example/v1',
        model: 'b-model',
        hasApiKey: true,
      },
    })
  })
})
