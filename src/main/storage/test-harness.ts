import type Database from 'better-sqlite3'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect } from 'vitest'
import type { IpcErrorCode } from '../../shared/ipc.ts'
import { RequestError } from '../ipc/result.ts'
import { createStorageClient, type StorageService } from './client.ts'
import { StorageRepository } from './repository.ts'
import type { SecretCipher } from './secrets.ts'

const directories: string[] = []
const clients: StorageService[] = []
const repositories: StorageRepository[] = []

afterEach(async () => {
  for (const client of clients.splice(0)) await client.close().catch(() => {})
  for (const repository of repositories.splice(0)) repository.close()
  for (const dir of directories.splice(0)) await rm(dir, { recursive: true, force: true })
})

export async function workspace() {
  const dir = await mkdtemp(join(tmpdir(), 'sova-storage-'))
  directories.push(dir)
  return dir
}

export function restoreV6(db: Database.Database) {
  db.exec(`DROP TABLE achievement_evidence; DROP TABLE achievements;
    DELETE FROM schema_migrations WHERE version > 6; PRAGMA user_version=6`)
}

export function restoreV4(db: Database.Database) {
  restoreV6(db)
  db.exec(`DROP TABLE card_dates; DROP TABLE recent_spaces; DROP TABLE favorite_spaces; DROP TABLE semester_selection;
    DROP TABLE space_semesters; DROP TABLE semesters;
    DELETE FROM schema_migrations WHERE version > 4; PRAGMA user_version=4`)
}

export function createRepository(dir: string, name = 'sova.db') {
  const repository = new StorageRepository(join(dir, name))
  repositories.push(repository)
  return repository
}

export function createClient(dir: string, dbPath = join(dir, 'sova.db')) {
  const client = createStorageClient({
    dbPath,
    workerUrl: new URL('./worker.ts', import.meta.url),
  })
  clients.push(client)
  return client
}

function makePdf(pageCount: number, marker = 'default') {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Kids [${Array.from({ length: pageCount }, (_, i) => `${3 + i} 0 R`).join(' ')}] /Count ${pageCount} >>`,
  ]
  for (let i = 0; i < pageCount; i++) {
    objects.push('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>')
  }
  let body = '%PDF-1.4\n'
  objects.forEach((object, index) => {
    body += `${index + 1} 0 obj\n${object}\nendobj\n`
  })
  body += `%% marker:${marker}\n%%EOF\n`
  return Buffer.from(body, 'latin1')
}

export async function writePdf(dir: string, name: string, pageCount = 2, marker = name) {
  const path = join(dir, name)
  const bytes = makePdf(pageCount, marker)
  await writeFile(path, bytes)
  return { path, bytes }
}

export async function expectCode(action: () => unknown, code: IpcErrorCode) {
  try {
    await action()
  } catch (error) {
    expect(error).toBeInstanceOf(RequestError)
    expect((error as RequestError).error.code).toBe(code)
    return
  }
  throw new Error(`Expected RequestError ${code}`)
}

export function fakeCipher(available = true): SecretCipher {
  const key = Buffer.from('sova-test-cipher-key')
  const xor = (input: Buffer) =>
    Buffer.from(input.map((byte, index) => byte ^ key[index % key.length]!))
  return {
    isAvailable: () => available,
    encryptString: (plainText) => xor(Buffer.from(plainText, 'utf8')),
    decryptString: (encrypted) => xor(Buffer.from(encrypted)).toString('utf8'),
  }
}
