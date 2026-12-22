/**
 * Opens this device's identity: finds the storage key, decrypts the secrets, builds the engine.
 * Used by the page and by the service worker, which has no window and cannot ask for a passphrase.
 */
import { type Buf, b64, random, unb64, utf8 } from '../core/bytes.ts'
import { Database, type KeyRecord, Vessel } from '../core/db.ts'
import { Engine } from '../core/engine.ts'
import type { Secrets } from '../core/identity.ts'
import init, { argon2id } from '../core/mls/pkg/mls.js'
import { Network } from '../core/net.ts'
import { importKey, open, seal } from '../core/seal.ts'

const desktop = typeof window === 'undefined' ? undefined : window.splinceDesktop
/** Desktop builds are not served by the server they talk to. */
export const isBundled = !!desktop
const KEYSTORE_ENTRY = 'storage-key'
const SERVER_ENTRY = 'splince-server'

export const serverOrigin = (): string =>
  isBundled ? (localStorage.getItem(SERVER_ENTRY) ?? '') : self.location.origin
export const setServerOrigin = (origin: string) => localStorage.setItem(SERVER_ENTRY, origin)

export type Opening =
  | { state: 'none' }
  | { state: 'locked' }
  | { state: 'open'; session: Session }

export class Session {
  readonly vessel: Vessel
  readonly db: Database
  readonly net: Network
  readonly engine: Engine
  readonly #rawKey: Buf

  constructor(vessel: Vessel, rawKey: Buf, db: Database, secrets: Secrets) {
    this.vessel = vessel
    this.#rawKey = rawKey
    this.db = db
    this.net = new Network(serverOrigin())
    this.net.authenticate(secrets)
    this.engine = new Engine(secrets, this.db, this.net)
    this.net.onPush = this.engine.handlePush
  }

  /** Turns the app lock on (with a passphrase) or off (null). */
  async setLock(passphrase: string | null) {
    if (passphrase === null) return this.vessel.write(await bareRecord(this.#rawKey))
    const salt = random(16)
    const key = await importKey(argon2id(utf8(passphrase.normalize('NFKC')), salt))
    await this.vessel.write({ wrapped: b64(await seal(key, this.#rawKey)), salt: b64(salt), bare: null })
    await desktop?.storeSecret(KEYSTORE_ENTRY, null)
  }

  close() {
    this.net.disconnect()
    this.engine.dispose()
    this.db.close()
  }
}

/** Prefers the operating system's key store; browsers have none that pages can use. */
async function bareRecord(rawKey: Buf): Promise<KeyRecord> {
  const stored = await desktop?.storeSecret(KEYSTORE_ENTRY, b64(rawKey))
  return { wrapped: null, salt: null, bare: stored ? null : b64(rawKey) }
}

async function rawKeyOf(record: KeyRecord, passphrase?: string): Promise<Buf | null> {
  if (record.wrapped && record.salt) {
    if (passphrase === undefined) return null
    const key = await importKey(argon2id(utf8(passphrase.normalize('NFKC')), unb64(record.salt)))
    return open(key, unb64(record.wrapped))
  }
  const bare = record.bare ?? (await desktop?.readSecret(KEYSTORE_ENTRY))
  if (!bare) throw new Error('storage key unavailable')
  return unb64(bare)
}

/** Throws if the passphrase is wrong. */
export async function openSession(passphrase?: string): Promise<Opening> {
  await init()
  if (!(await Vessel.exists())) return { state: 'none' }
  const vessel = await Vessel.open()
  try {
    const record = await vessel.read()
    if (!record) {
      vessel.db.close()
      return { state: 'none' }
    }
    const rawKey = await rawKeyOf(record, passphrase)
    if (!rawKey) {
      vessel.db.close()
      return { state: 'locked' }
    }
    const db = await Database.open(vessel.db, rawKey)
    const secrets = await db.value<Secrets>('secrets')
    if (!secrets) throw new Error('secrets missing')
    return { state: 'open', session: new Session(vessel, rawKey, db, secrets) }
  } catch (error) {
    vessel.db.close()
    throw error
  }
}

/** Stores a new device's secrets. Call only after the server has accepted the device. */
export async function createSession(secrets: Secrets): Promise<Session> {
  await init()
  const vessel = await Vessel.open()
  const rawKey = random(32)
  const db = await Database.open(vessel.db, rawKey)
  const batch = db.batch()
  batch.value('secrets', secrets)
  await db.commit(batch)
  await vessel.write(await bareRecord(rawKey))
  return new Session(vessel, rawKey, db, secrets)
}

/** Removes everything Splince has stored on this device. */
export async function eraseDevice(session: Session | null) {
  session?.net.disconnect()
  session?.engine.dispose()
  const registration = await navigator.serviceWorker?.getRegistration()
  const push = await registration?.pushManager?.getSubscription()
  await push?.unsubscribe().catch(() => {})
  await desktop?.storeSecret(KEYSTORE_ENTRY, null)
  await (session?.vessel ?? (await Vessel.open())).erase()
  localStorage.clear()
}
