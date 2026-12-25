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
  /** Durably record the staged secret operations for a settings.json hash before rename. */
  stageCommit(settingsHash: string, ops: SecretCommitOperation[]): Promise<void>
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
    | 'finalizePendingSecretCommit'
    | 'reconcilePendingSecrets'
  >,
): ProviderSecretStore {
  return {
    list: () => storage.listProviderSecrets(),
    has: (providerId) => storage.hasProviderSecret(providerId),
    get: (providerId) => storage.getProviderSecret(providerId),
    set: (providerId, encrypted) => storage.setProviderSecret(providerId, encrypted),
    delete: (providerId) => storage.deleteProviderSecret(providerId),
    stageCommit: (settingsHash, ops) =>
      storage.stageSecretCommit(
        settingsHash,
        ops.map((op) => ({ providerId: op.providerId, encryptedKey: op.encryptedKey })),
      ),
    finalizeCommit: (settingsHash) => storage.finalizePendingSecretCommit(settingsHash),
    reconcile: (settingsHash) => storage.reconcilePendingSecrets(settingsHash),
  }
}
