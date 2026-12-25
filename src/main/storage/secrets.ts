export interface SecretCipher {
  isAvailable(): boolean
  encryptString(plainText: string): Buffer
  decryptString(encrypted: Buffer): string
}

export interface ProviderSecretStore {
  list(): Promise<string[]>
  has(providerId: string): Promise<boolean>
  get(providerId: string): Promise<Buffer | undefined>
  set(providerId: string, encrypted: Buffer): Promise<void>
  delete(providerId: string): Promise<void>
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
    'listProviderSecrets' | 'hasProviderSecret' | 'setProviderSecret' | 'getProviderSecret' | 'deleteProviderSecret'
  >,
): ProviderSecretStore {
  return {
    list: () => storage.listProviderSecrets(),
    has: (providerId) => storage.hasProviderSecret(providerId),
    get: (providerId) => storage.getProviderSecret(providerId),
    set: (providerId, encrypted) => storage.setProviderSecret(providerId, encrypted),
    delete: (providerId) => storage.deleteProviderSecret(providerId),
  }
}
