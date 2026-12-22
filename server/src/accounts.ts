import { createHash, timingSafeEqual } from 'node:crypto'
import { LIMITS, TOKEN_LIFETIME, signedStrings } from '../../shared/protocol.ts'
import type { Result } from '../../shared/protocol.ts'
import type { Config } from './config.ts'
import { day, encode } from './db.ts'
import type { Db } from './db.ts'
import { ApiError } from './errors.ts'
import type { Groups } from './groups.ts'
import { deriveId, verifySignature } from './identity.ts'
import { bytes } from './validate.ts'

export interface Session {
  account: string
  device: string
}

/** Tolerated clock difference in seconds, for clients that are ahead of the server. */
const CLOCK_SKEW = 300
/** Days after which an unused device is signed out. */
const DEVICE_DAYS = 180
/** Days in which an account counts as new. */
const NEW_DAYS = 3
/** Days a vault outlives its last use. The recovery phrase is worthless without it. */
const VAULT_DAYS = 365

const sha256 = (value: string) => createHash('sha256').update(value, 'utf8').digest()
const tombstone = (id: string) => sha256(`splince-tombstone-v1\n${id}`)
const signature = bytes(64, 64)

/** Accounts, their devices and proof of who is calling. */
export class Accounts {
  readonly #config: Config
  readonly #db: Db
  readonly #groups: Groups

  constructor(config: Config, db: Db, groups: Groups) {
    this.#config = config
    this.#db = db
    this.#groups = groups
  }

  register(accountKey: Buffer, deviceKey: Buffer, certificate: Buffer, invite?: string): Result<'register'> {
    const db = this.#db
    if (!verifySignature(accountKey, signedStrings.deviceCertificate(encode(deviceKey)), certificate)) {
      throw new ApiError('unauthorized')
    }
    const account = deriveId('account', accountKey)
    const device = deriveId('device', deviceKey)
    return db.transaction(() => {
      if (db.get('SELECT 1 FROM tombstones WHERE hash IN (?, ?)', tombstone(device), tombstone(account))) throw new ApiError('forbidden')
      const existing = db.get<{ account: string }>('SELECT account FROM devices WHERE id = ?', device)
      if (existing) {
        if (existing.account !== account) throw new ApiError('forbidden')
        return { account, device, created: false }
      }

      const created = !db.get('SELECT 1 FROM accounts WHERE id = ?', account)
      if (created) {
        this.#requireAdmission(invite)
        db.run('INSERT INTO accounts (id, key, seen_day) VALUES (?, ?, ?)', account, accountKey, day())
      }
      const { count } = db.get<{ count: number }>('SELECT count(*) AS count FROM devices WHERE account = ?', account)!
      if (count >= LIMITS.devicesPerAccount) throw new ApiError('full')
      db.run(
        'INSERT INTO devices (id, account, key, certificate, created_day, seen_day) VALUES (?, ?, ?, ?, ?, ?)',
        device, account, deviceKey, certificate, day(), day())
      return { account, device, created }
    })
  }

  #requireAdmission(invite = ''): void {
    if (this.#config.registration === 'closed') throw new ApiError('registration_closed')
    if (this.#config.registration === 'invite' && !timingSafeEqual(sha256(invite), sha256(this.#config.inviteCode))) {
      throw new ApiError('invite_required')
    }
  }

  /** The name clients sign into their tokens, so that another server cannot replay them here. */
  #host(requestHost: string): string {
    return this.#config.publicUrl?.host ?? requestHost
  }

  authenticate(token: string, requestHost: string): Session {
    const [, device, expires, signed] = /^([0-9A-Z]{25})\.(\d{1,12})\.([\w-]{86})$/.exec(token) ?? []
    if (!device || !expires || !signed || !withinLifetime(Number(expires))) throw new ApiError('unauthorized')

    const row = this.#db.get<{ account: string; key: Uint8Array; seen_day: string }>(
      'SELECT account, key, seen_day FROM devices WHERE id = ?', device)
    const message = signedStrings.token(this.#host(requestHost), device, Number(expires))
    if (!row || !verifySignature(row.key, message, signature(signed))) throw new ApiError('unauthorized')

    if (row.seen_day !== day()) this.touch({ account: row.account, device })
    return { account: row.account, device }
  }

  touch({ account, device }: Session): void {
    this.#db.transaction(() => {
      this.#db.run('UPDATE devices SET seen_day = ? WHERE id = ?', day(), device)
      this.#db.run('UPDATE accounts SET seen_day = ? WHERE id = ?', day(), account)
    })
  }

  has(device: string): boolean {
    return Boolean(this.#db.get('SELECT 1 FROM devices WHERE id = ?', device))
  }

  exists(key: Buffer): boolean {
    return Boolean(this.#db.get('SELECT 1 FROM accounts WHERE key = ?', key))
  }

  /** Anyone can make accounts where registration is open, so the first days count for less. */
  isNewcomer(account: string): boolean {
    if (this.#config.registration !== 'open') return false
    const { first } = this.#db.get<{ first: string | null }>('SELECT min(created_day) AS first FROM devices WHERE account = ?', account)!
    return first === null || first > day(NEW_DAYS)
  }

  devices(account: string): string[] {
    return this.#db.all<{ id: string }>('SELECT id FROM devices WHERE account = ?', account).map(({ id }) => id)
  }

  list(account: string): Result<'devices.list'> {
    type Row = Record<'accountKey' | 'deviceKey' | 'certificate', Uint8Array> & Record<'id' | 'created_day' | 'seen_day', string>
    const rows = this.#db.all<Row>(
      `SELECT d.id, a.key AS accountKey, d.key AS deviceKey, d.certificate, d.created_day, d.seen_day
       FROM devices d JOIN accounts a ON a.id = d.account WHERE a.id = ? ORDER BY d.created_day, d.id`, account)
    return {
      devices: rows.map((row) => ({
        device: row.id,
        identity: {
          accountKey: encode(row.accountKey),
          deviceKey: encode(row.deviceKey),
          certificate: encode(row.certificate),
        },
        createdDay: row.created_day,
        seenDay: row.seen_day,
      })),
    }
  }

  /** Signs a device of the account out for good. */
  removeDevice(account: string, device: string): void {
    this.#db.transaction(() => {
      if (!this.devices(account).includes(device)) throw new ApiError('not_found')
      this.#db.run('INSERT INTO tombstones (hash) VALUES (?)', tombstone(device))
      this.#deleteDevice(device)
    })
  }

  #deleteDevice(device: string): void {
    const groups = this.#groups.of(device)
    this.#db.run('DELETE FROM devices WHERE id = ?', device)
    groups.forEach((group) => this.#groups.settle(group))
  }

  deleteAccount(account: string, requestHost: string, expires: number, signed: Buffer): void {
    const row = this.#db.get<{ key: Uint8Array }>('SELECT key FROM accounts WHERE id = ?', account)
    const message = signedStrings.accountDeletion(this.#host(requestHost), account, expires)
    if (!row || !withinLifetime(expires) || !verifySignature(row.key, message, signed)) throw new ApiError('unauthorized')
    this.#db.transaction(() => this.#delete(account))
    this.#db.checkpoint()
  }

  #delete(account: string): void {
    this.devices(account).forEach((device) => this.#deleteDevice(device))
    this.#db.run('DELETE FROM accounts WHERE id = ?', account) // Cascades to the vault and pending uploads.
  }

  /** The operator's decision: deletes the account and keeps its identity from registering again. */
  close(account: string): boolean {
    return this.#db.transaction(() => {
      if (!this.#db.get('SELECT 1 FROM accounts WHERE id = ?', account)) return false
      this.#delete(account)
      this.#db.run('INSERT INTO tombstones (hash) VALUES (?) ON CONFLICT DO NOTHING', tombstone(account))
      return true
    })
  }

  /** Housekeeping. Devices that expire this way may register again. */
  expire(): void {
    this.#db.transaction(() => {
      this.#db.all<{ id: string }>('SELECT id FROM devices WHERE seen_day < ?', day(DEVICE_DAYS))
        .forEach(({ id }) => this.#deleteDevice(id))
      this.#db.run(
        `DELETE FROM accounts WHERE id NOT IN (SELECT account FROM devices)
         AND (seen_day < ? OR id NOT IN (SELECT account FROM vaults))`, day(VAULT_DAYS))
    })
  }
}

function withinLifetime(expires: number): boolean {
  const now = Date.now() / 1000
  return expires > now && expires <= now + TOKEN_LIFETIME + CLOCK_SKEW
}
