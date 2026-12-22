import { statfsSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import type { Config } from './config.ts'
import type { Db } from './db.ts'
import { ApiError } from './errors.ts'

/** Decides whether there is room for more, and how fast files may travel. */
export class Storage {
  readonly #config: Config
  readonly #db: Db
  /** When the transfers let through so far will have used up their time. */
  #busyUntil = 0

  constructor(config: Config, db: Db) {
    this.#config = config
    this.#db = db
  }

  /** Other programs on this machine need the disk too, so some of it is never touched. */
  requireDisk(bytes = 0): void {
    const { bavail, bsize } = statfsSync(this.#config.dataDir)
    if (bavail * bsize - bytes < this.#config.minFreeBytes) throw new ApiError('full')
  }

  /** `newcomer`: only half of the space is open to accounts that anyone could have made just now. */
  requireFiles(bytes: number, newcomer: boolean): void {
    const { used } = this.#db.get<{ used: number }>('SELECT coalesce(sum(bytes), 0) AS used FROM blobs')!
    this.#require(used + bytes, this.#config.storageLimitBytes, newcomer)
    this.requireDisk(bytes)
  }

  /** For everything kept in the database. Freed pages are reused, so they count as room. */
  requireMessages(newcomer: boolean): void {
    this.#require(this.#db.size(), this.#config.messageLimitBytes, newcomer)
    this.requireDisk()
  }

  #require(used: number, limit: number, newcomer: boolean): void {
    if (used > (newcomer ? limit / 2 : limit)) throw new ApiError('full')
  }

  /** Passes a file through, holding it back so that all transfers together stay below the limit. */
  readonly paced = async function* (this: Storage, chunks: AsyncIterable<Buffer>): AsyncGenerator<Buffer> {
    const { fileBytesPerSecond } = this.#config
    for await (const chunk of chunks) {
      if (fileBytesPerSecond) {
        const now = Date.now()
        const start = Math.max(now, this.#busyUntil)
        this.#busyUntil = start + (chunk.length / fileBytesPerSecond) * 1000
        if (start > now) await sleep(start - now)
      }
      yield chunk
    }
  }.bind(this)
}
