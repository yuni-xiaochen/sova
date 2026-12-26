export interface SecretCipher {
  isAvailable(): boolean
  encryptString(plainText: string): Buffer
  decryptString(encrypted: Buffer): string
}

export interface SecretCommitOperation {
  providerId: string
  /** null deletes the secret; otherwise the encrypted ciphertext bytes. */
  encryptedKey: Buffer | null
}

export interface ProviderSecretStore {
  list(): Promise<string[]>
  has(providerId: string): Promise<boolean>
  get(providerId: string): Promise<Buffer | undefined>
  set(providerId: string, encrypted: Buffer): Promise<void>
  delete(providerId: string): Promise<void>
  /** Durably record staged secret operations for a settings.json hash before rename. */
  stageCommit(settingsHash: string, commitId: string, ops: SecretCommitOperation[]): Promise<void>
  /** Remove an uncommitted staging row identified by commitId without applying it. */
  abortCommit(commitId: string): Promise<void>
  hasPendingCommit(): Promise<boolean>
  /** Provider ids touched by the staged commit, when the store can expose them. */
  pendingCommitProviders?(): Promise<string[]>
  /** Atomically apply staged operations matching settingsHash and clear the staging row. */
  finalizeCommit(settingsHash: string): Promise<boolean>
  /** Apply a matching staged commit, or discard a stale one, based on the actual disk hash. */
  reconcile(settingsHash: string | null): Promise<boolean>
}

interface SafeStorageLike {
  isEncryptionAvailable(): boolean
  encryptString(plainText: string): Buffer
  decryptString(encrypted: Buffer): string
}

export function createElectronSecretCipher(storage: SafeStorageLike): SecretCipher {
  return {
    isAvailable: () => storage.isEncryptionAvailable(),
    encryptString: (plainText) => storage.encryptString(plainText),
    decryptString: (encrypted) => storage.decryptString(encrypted),
  }
}

export function createStorageSecretStore(
  storage: Pick<
    import('./client.ts').StorageService,
    | 'listProviderSecrets'
    | 'hasProviderSecret'
    | 'setProviderSecret'
    | 'getProviderSecret'
    | 'deleteProviderSecret'
    | 'stageSecretCommit'
    | 'abortPendingSecretCommit'
    | 'hasPendingSecretCommit'
    | 'finalizePendingSecretCommit'
    | 'reconcilePendingSecrets'
  > &
    Partial<Pick<import('./client.ts').StorageService, 'pendingSecretCommitProviders'>>,
): ProviderSecretStore {
  return {
    list: () => storage.listProviderSecrets(),
    has: (providerId) => storage.hasProviderSecret(providerId),
    get: (providerId) => storage.getProviderSecret(providerId),
    set: (providerId, encrypted) => storage.setProviderSecret(providerId, encrypted),
    delete: (providerId) => storage.deleteProviderSecret(providerId),
    stageCommit: (settingsHash, commitId, ops) =>
      storage.stageSecretCommit(
        settingsHash,
        commitId,
        ops.map((op) => ({ providerId: op.providerId, encryptedKey: op.encryptedKey })),
      ),
    abortCommit: (commitId) => storage.abortPendingSecretCommit(commitId),
    hasPendingCommit: () => storage.hasPendingSecretCommit(),
    pendingCommitProviders: () =>
      typeof storage.pendingSecretCommitProviders === 'function'
        ? storage.pendingSecretCommitProviders()
        : Promise.resolve([]),
    finalizeCommit: (settingsHash) => storage.finalizePendingSecretCommit(settingsHash),
    reconcile: (settingsHash) => storage.reconcilePendingSecrets(settingsHash),
  }
}
