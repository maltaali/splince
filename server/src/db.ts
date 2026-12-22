import { DatabaseSync } from 'node:sqlite'
import type { SQLInputValue, StatementSync } from 'node:sqlite'
import { join } from 'node:path'

/**
 * Append only: entry N upgrades a database from `user_version` N to N + 1.
 * Days are ISO dates. The only precise times are those of events, welcomes and send receipts.
 */
const MIGRATIONS = [
  `
  CREATE TABLE accounts (
    id TEXT PRIMARY KEY,
    key BLOB NOT NULL UNIQUE CHECK (length(key) = 32),
    seen_day TEXT NOT NULL
  ) STRICT;

  CREATE TABLE vaults (
    account TEXT PRIMARY KEY REFERENCES accounts ON DELETE CASCADE,
    rev INTEGER NOT NULL CHECK (rev > 0),
    body BLOB NOT NULL
  ) STRICT;

  CREATE TABLE devices (
    id TEXT PRIMARY KEY,
    account TEXT NOT NULL REFERENCES accounts ON DELETE CASCADE,
    key BLOB NOT NULL UNIQUE CHECK (length(key) = 32),
    certificate BLOB NOT NULL CHECK (length(certificate) = 64),
    created_day TEXT NOT NULL,
    seen_day TEXT NOT NULL,
    last_resort BLOB,
    push TEXT                       -- PushSubscriptionData as JSON
  ) STRICT;
  CREATE INDEX devices_account ON devices (account);

  -- Hashes of removed device ids. They keep a stolen device out without saying whose it was.
  CREATE TABLE tombstones (hash BLOB PRIMARY KEY) STRICT, WITHOUT ROWID;

  CREATE TABLE key_packages (
    id INTEGER PRIMARY KEY,
    device TEXT NOT NULL REFERENCES devices ON DELETE CASCADE,
    body BLOB NOT NULL
  ) STRICT;
  CREATE INDEX key_packages_device ON key_packages (device);

  CREATE TABLE groups (
    id TEXT PRIMARY KEY,
    info BLOB NOT NULL,
    last_seq INTEGER NOT NULL DEFAULT 0,
    last_commit INTEGER NOT NULL DEFAULT 0 CHECK (last_commit <= last_seq),
    purged INTEGER NOT NULL DEFAULT 0 CHECK (purged <= last_seq)  -- events up to here are gone
  ) STRICT;

  CREATE TABLE members (
    group_id TEXT NOT NULL REFERENCES groups ON DELETE CASCADE,
    device TEXT NOT NULL REFERENCES devices ON DELETE CASCADE,
    cursor INTEGER NOT NULL,        -- last acknowledged seq
    push INTEGER NOT NULL DEFAULT 1 CHECK (push IN (0, 1)),
    PRIMARY KEY (group_id, device)
  ) STRICT, WITHOUT ROWID;
  CREATE INDEX members_device ON members (device);

  CREATE TABLE events (
    group_id TEXT NOT NULL REFERENCES groups ON DELETE CASCADE,
    seq INTEGER NOT NULL CHECK (seq > 0),
    kind TEXT NOT NULL CHECK (kind IN ('message', 'commit')),
    body BLOB NOT NULL,
    ts INTEGER NOT NULL,
    PRIMARY KEY (group_id, seq)
  ) STRICT;
  CREATE INDEX events_ts ON events (ts);

  -- Makes retried sends idempotent. The hash hides which device sent the event.
  CREATE TABLE receipts (
    hash BLOB PRIMARY KEY,
    group_id TEXT NOT NULL REFERENCES groups ON DELETE CASCADE,
    seq INTEGER NOT NULL,
    ts INTEGER NOT NULL
  ) STRICT, WITHOUT ROWID;
  CREATE INDEX receipts_group ON receipts (group_id);
  CREATE INDEX receipts_ts ON receipts (ts);

  CREATE TABLE inbox (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    device TEXT NOT NULL REFERENCES devices ON DELETE CASCADE,
    group_id TEXT NOT NULL REFERENCES groups ON DELETE CASCADE,
    seq INTEGER NOT NULL,
    body BLOB NOT NULL,
    ts INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX inbox_device ON inbox (device, group_id);
  CREATE INDEX inbox_group ON inbox (group_id);

  CREATE TABLE blobs (
    id TEXT PRIMARY KEY,
    parts INTEGER NOT NULL CHECK (parts > 0),
    bytes INTEGER NOT NULL CHECK (bytes > 0),
    created_day TEXT NOT NULL,
    uploader TEXT REFERENCES accounts ON DELETE CASCADE  -- NULL once the upload is complete
  ) STRICT;
  CREATE INDEX blobs_uploader ON blobs (uploader);

  -- Parts received so far. Emptied once the upload is complete.
  CREATE TABLE blob_parts (
    blob TEXT NOT NULL REFERENCES blobs ON DELETE CASCADE,
    part INTEGER NOT NULL,
    bytes INTEGER NOT NULL,
    PRIMARY KEY (blob, part)
  ) STRICT, WITHOUT ROWID;
  `,
]

/** Thin wrapper that caches prepared statements and types the rows. */
export class Db {
  readonly #sqlite: DatabaseSync
  readonly #statements = new Map<string, StatementSync>()

  constructor(dataDir: string) {
    this.#sqlite = new DatabaseSync(join(dataDir, 'splince.db'), { timeout: 5000 })
    // `synchronous=FULL`: an acknowledged commit must survive a power cut, or its seq would be reused.
    // `secure_delete`: deleted ciphertext is overwritten instead of lingering in free pages.
    this.#sqlite.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = FULL;
      PRAGMA foreign_keys = ON;
      PRAGMA secure_delete = ON;
    `)
    const version = this.get<{ user_version: number }>('PRAGMA user_version')?.user_version ?? 0
    if (version > MIGRATIONS.length) throw new Error('The database was written by a newer version of Splince')
    MIGRATIONS.slice(version).forEach((sql, index) => {
      this.transaction(() => this.#sqlite.exec(`${sql}; PRAGMA user_version = ${version + index + 1}`))
    })
  }

  #prepare(sql: string): StatementSync {
    let statement = this.#statements.get(sql)
    if (!statement) this.#statements.set(sql, (statement = this.#sqlite.prepare(sql)))
    return statement
  }

  get<Row>(sql: string, ...values: SQLInputValue[]): Row | undefined {
    return this.#prepare(sql).get(...values) as Row | undefined
  }

  all<Row>(sql: string, ...values: SQLInputValue[]): Row[] {
    return this.#prepare(sql).all(...values) as Row[]
  }

  /** For results that may be large: rows are read only as far as the caller iterates. */
  iterate<Row>(sql: string, ...values: SQLInputValue[]): Iterable<Row> {
    return this.#prepare(sql).iterate(...values) as Iterable<Row>
  }

  /** Returns the number of changed rows. */
  run(sql: string, ...values: SQLInputValue[]): number {
    return Number(this.#prepare(sql).run(...values).changes)
  }

  /**
   * Like `transaction`, without waiting for the disk. A power cut may undo it, but
   * never leaves it half done. Only for changes that clients simply repeat.
   */
  relaxedTransaction(work: () => void): void {
    this.#sqlite.exec('PRAGMA synchronous = NORMAL')
    try {
      this.transaction(work)
    } finally {
      this.#sqlite.exec('PRAGMA synchronous = FULL')
    }
  }

  /** Everything is synchronous on one connection, so transactions never interleave. */
  transaction<T>(work: () => T): T {
    this.#sqlite.exec('BEGIN IMMEDIATE')
    try {
      const result = work()
      this.#sqlite.exec('COMMIT')
      return result
    } catch (error) {
      if (this.#sqlite.isTransaction) this.#sqlite.exec('ROLLBACK')
      throw error
    }
  }

  /** Bytes in use, without free pages. */
  size(): number {
    const pragma = (name: string) => Object.values(this.get<Record<string, number>>(`PRAGMA ${name}`)!)[0]!
    return (pragma('page_count') - pragma('freelist_count')) * pragma('page_size')
  }

  /** Folds the write-ahead log into the database, so that deleted data is gone from there too. */
  checkpoint(): void {
    this.#sqlite.exec('PRAGMA wal_checkpoint(TRUNCATE)')
  }

  close(): void {
    this.#sqlite.close()
  }
}

/** Writes a consistent copy. Works from a second process while the server is running. */
export function backup(dataDir: string, file: string): void {
  const sqlite = new DatabaseSync(join(dataDir, 'splince.db'), { readOnly: true, timeout: 5000 })
  try {
    sqlite.prepare('VACUUM INTO ?').run(file)
  } finally {
    sqlite.close()
  }
}

export const DAY = 86_400_000

/** The ISO date `daysAgo` days before today (UTC). ISO dates compare correctly as text. */
export function day(daysAgo = 0): string {
  return new Date(Date.now() - daysAgo * DAY).toISOString().slice(0, 10)
}

/** Base64url of a BLOB column, without copying it first. */
export function encode(blob: Uint8Array): string {
  return Buffer.from(blob.buffer, blob.byteOffset, blob.byteLength).toString('base64url')
}
