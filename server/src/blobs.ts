import { randomBytes } from 'node:crypto'
import { createReadStream, createWriteStream, renameSync } from 'node:fs'
import type { ReadStream } from 'node:fs'
import { mkdir, readdir, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { LIMITS } from '../../shared/protocol.ts'
import type { Result } from '../../shared/protocol.ts'
import type { Config } from './config.ts'
import { DAY, day } from './db.ts'
import type { Db } from './db.ts'
import { ApiError } from './errors.ts'
import type { Storage } from './storage.ts'

/** Room for what encryption adds to each part. */
const PART_OVERHEAD = 1024
export const MAX_PART = LIMITS.partBytes + PART_OVERHEAD
const PENDING_PER_ACCOUNT = 50

interface BlobRow {
  parts: number
  bytes: number
  uploader: string | null
}

/**
 * Encrypted files as `blobs/<id>/<part>`. Both names are generated or matched against
 * the database before they are used, so no request text ever becomes a path.
 */
export class Blobs {
  readonly #config: Config
  readonly #db: Db
  readonly #storage: Storage
  readonly #dir: string

  constructor(config: Config, db: Db, storage: Storage) {
    this.#config = config
    this.#db = db
    this.#storage = storage
    this.#dir = join(config.dataDir, 'blobs')
  }

  create(account: string, parts: number, bytes: number, newcomer: boolean): Result<'blob.create'> {
    // Clients pad files by up to 12 % to hide their exact size; the limit is meant for the file itself.
    if (bytes > this.#config.maxFileBytes * 1.125 + parts * PART_OVERHEAD) throw new ApiError('too_large')
    if (bytes < parts || bytes > parts * MAX_PART) throw new ApiError('bad_request')
    const { pending } = this.#db.get<{ pending: number }>('SELECT count(*) AS pending FROM blobs WHERE uploader = ?', account)!
    if (pending >= PENDING_PER_ACCOUNT) throw new ApiError('full')
    this.#storage.requireFiles(bytes, newcomer)

    const blob = randomBytes(16).toString('base64url')
    this.#db.run('INSERT INTO blobs (id, parts, bytes, created_day, uploader) VALUES (?, ?, ?, ?, ?)', blob, parts, bytes, day(), account)
    return { blob, expires: Date.parse(day()) + (this.#config.retentionDays + 1) * DAY }
  }

  #find(blob: string, part: number): BlobRow {
    const row = this.#db.get<BlobRow>('SELECT parts, bytes, uploader FROM blobs WHERE id = ?', blob)
    if (!row || part >= row.parts) throw new ApiError('not_found')
    return row
  }

  /** Repeating a part is harmless: it replaces an unfinished upload and leaves a finished one alone. */
  async write(account: string, blob: string, part: number, length: number | undefined, source: Readable): Promise<void> {
    const { uploader } = this.#find(blob, part)
    if (uploader === null) return
    if (uploader !== account) throw new ApiError('forbidden')
    if (length !== undefined && length > MAX_PART) throw new ApiError('too_large')
    this.#storage.requireDisk(MAX_PART) // Again: other programs use the disk as well.

    const temporary = join(this.#dir, blob, `${part}.${randomBytes(8).toString('hex')}.tmp`)
    let size = 0
    await mkdir(join(this.#dir, blob), { recursive: true })
    try {
      await pipeline(
        source,
        this.#storage.paced,
        async function* (chunks: AsyncIterable<Buffer>) {
          for await (const chunk of chunks) {
            size += chunk.length
            if (size > MAX_PART) throw new ApiError('too_large')
            yield chunk
          }
        },
        createWriteStream(temporary, { flags: 'wx', flush: true }),
      )
      this.#db.transaction(() => this.#finishPart(blob, part, size, temporary))
    } catch (error) {
      await rm(temporary, { force: true })
      throw error
    }
  }

  #finishPart(blob: string, part: number, size: number, temporary: string): void {
    const { parts, bytes, uploader } = this.#find(blob, part) // Again: the upload took a while.
    if (uploader === null) throw new ApiError('conflict')
    this.#db.run(
      'INSERT INTO blob_parts (blob, part, bytes) VALUES (?, ?, ?) ON CONFLICT DO UPDATE SET bytes = excluded.bytes', blob, part, size)
    const received = this.#db.get<{ parts: number; bytes: number }>(
      'SELECT count(*) AS parts, sum(bytes) AS bytes FROM blob_parts WHERE blob = ?', blob)!
    if (received.bytes > bytes) throw new ApiError('too_large')
    if (received.parts === parts) {
      this.#db.run('UPDATE blobs SET uploader = NULL WHERE id = ?', blob)
      this.#db.run('DELETE FROM blob_parts WHERE blob = ?', blob)
    }
    renameSync(temporary, join(this.#dir, blob, String(part)))
  }

  /** Knowing the random id is the permission to read. */
  async read(blob: string, part: number): Promise<{ size: number; open: () => ReadStream }> {
    if (this.#find(blob, part).uploader !== null) throw new ApiError('not_found')
    const file = join(this.#dir, blob, String(part))
    // Encrypted backups leave files out, so after a restore a row can be all there is.
    const { size } = await stat(file).catch((error: NodeJS.ErrnoException) => {
      throw error.code === 'ENOENT' ? new ApiError('not_found') : error
    })
    return { size, open: () => createReadStream(file) }
  }

  /** Forgets old files and abandoned uploads, then deletes every directory without a row. */
  async expire(): Promise<void> {
    this.#db.run('DELETE FROM blobs WHERE created_day < ? OR (uploader IS NOT NULL AND created_day < ?)', day(this.#config.retentionDays), day(1))
    await mkdir(this.#dir, { recursive: true })
    for (const name of await readdir(this.#dir)) {
      if (!this.#db.get('SELECT 1 FROM blobs WHERE id = ?', name)) await rm(join(this.#dir, name), { recursive: true, force: true })
    }
  }
}
