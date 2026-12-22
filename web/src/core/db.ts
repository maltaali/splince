/**
 * Encrypted local storage on IndexedDB.
 *
 * Values are sealed with the storage key. Ids are replaced by keyed hashes, so that not even who
 * the chats are with can be read; what stays visible are message times and sizes, which the
 * database needs for sorting. All writes of one operation are committed in a
 * single transaction, so cryptographic state and messages can never drift apart.
 */
import { hmac } from '@noble/hashes/hmac.js'
import { sha256 } from '@noble/hashes/sha2.js'
import { b64, type Buf, utf8 } from './bytes.ts'
import type { Chat, ChatId, GroupRecord, Message, OutboxItem } from './model.ts'
import { derive, importKey, openJson, open as openSealed, seal, sealJson } from './seal.ts'

const VERSION = 1

/** Stores whose rows are `{ …index fields, ct }`. `plain` holds only the wrapped key and flags. */
type Store = 'plain' | 'values' | 'groups' | 'mls' | 'packages' | 'chats' | 'messages' | 'outbox' | 'media'

interface Row {
  ct: Buf
  [index: string]: unknown
}

const done = <T>(request: IDBRequest<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })

const openDatabase = (name: string): Promise<IDBDatabase> => {
  const request = indexedDB.open(name, VERSION)
  request.onupgradeneeded = () => {
    const db = request.result
    for (const store of ['plain', 'values', 'groups', 'mls', 'packages', 'chats'])
      db.createObjectStore(store)
    const messages = db.createObjectStore('messages', { keyPath: 'id' })
    messages.createIndex('chat', ['chat', 'ts'])
    messages.createIndex('expires', 'expires')
    db.createObjectStore('outbox', { keyPath: 'id', autoIncrement: true })
    db.createObjectStore('media', { keyPath: 'id' }).createIndex('used', 'used')
  }
  return done(request)
}

/** Turns an id into what the database sees instead. */
type Tag = (id: string) => string

/** Collects the writes of one operation. */
export class Batch {
  readonly #work: Promise<(tx: IDBTransaction) => void>[] = []
  readonly #stores = new Set<Store>()
  readonly #key: CryptoKey
  readonly #tag: Tag

  constructor(key: CryptoKey, tag: Tag) {
    this.#key = key
    this.#tag = tag
  }

  #put(store: Store, value: Promise<Buf>, row: (ct: Buf) => unknown, id?: IDBValidKey) {
    this.#stores.add(store)
    this.#work.push(value.then((ct) => (tx) => void tx.objectStore(store).put(row(ct), id)))
  }

  #delete(store: Store, id: IDBValidKey) {
    this.#stores.add(store)
    this.#work.push(Promise.resolve((tx) => void tx.objectStore(store).delete(id)))
  }

  value(name: string, value: unknown) {
    this.#put('values', sealJson(this.#key, value), (ct) => ct, name)
  }
  group(record: GroupRecord, state?: Uint8Array) {
    this.#put('groups', sealJson(this.#key, record), (ct) => ct, this.#tag(record.id))
    if (state) this.#put('mls', seal(this.#key, state), (ct) => ct, this.#tag(record.id))
  }
  deleteGroup(id: string) {
    this.#delete('groups', this.#tag(id))
    this.#delete('mls', this.#tag(id))
  }
  keyPackage(reference: string, bytes: Uint8Array) {
    this.#put('packages', seal(this.#key, bytes), (ct) => ct, reference)
  }
  deleteKeyPackage(reference: string) {
    this.#delete('packages', reference)
  }
  chat(chat: Chat) {
    this.#put('chats', sealJson(this.#key, chat), (ct) => ct, this.#tag(chat.id))
  }
  deleteChat(id: ChatId) {
    this.#delete('chats', this.#tag(id))
  }
  message(message: Message) {
    const { ts, expires } = message
    const [id, chat] = [this.#tag(message.id), this.#tag(message.chat)]
    // Rows without `expires` are simply absent from that index.
    this.#put('messages', sealJson(this.#key, message), (ct) =>
      expires === undefined ? { id, chat, ts, ct } : { id, chat, ts, expires, ct },
    )
  }
  deleteMessage(id: string) {
    this.#delete('messages', this.#tag(id))
  }
  outbox(item: OutboxItem) {
    this.#put('outbox', sealJson(this.#key, item), (ct) =>
      item.id === undefined ? { ct } : { id: item.id, ct },
    )
  }
  deleteOutbox(id: number) {
    this.#delete('outbox', id)
  }

  /** Encrypts first, then writes everything in one transaction. */
  async commit(db: IDBDatabase): Promise<void> {
    if (!this.#work.length) return
    const writes = await Promise.all(this.#work)
    const tx = db.transaction([...this.#stores], 'readwrite', { durability: 'strict' })
    const finished = new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve()
      tx.onabort = () => reject(tx.error)
      tx.onerror = () => reject(tx.error)
    })
    for (const write of writes) write(tx)
    await finished
  }
}

export class Database {
  readonly #db: IDBDatabase
  readonly #key: CryptoKey
  readonly #tag: Tag

  private constructor(db: IDBDatabase, key: CryptoKey, tag: Tag) {
    this.#db = db
    this.#key = key
    this.#tag = tag
  }

  static async open(db: IDBDatabase, storageKey: Uint8Array): Promise<Database> {
    const secret = derive(storageKey, 'index')
    return new Database(db, await importKey(storageKey), (id) => b64(hmac(sha256, secret, utf8(id)).subarray(0, 16)))
  }

  batch = () => new Batch(this.#key, this.#tag)
  commit = (batch: Batch) => batch.commit(this.#db)
  close = () => this.#db.close()

  #store = (name: Store, mode: IDBTransactionMode = 'readonly') =>
    this.#db.transaction(name, mode).objectStore(name)
  #read = async <T>(ct: Buf | undefined): Promise<T | undefined> =>
    ct && openJson<T>(this.#key, ct)
  #readAll = async <T>(rows: Row[]): Promise<T[]> =>
    Promise.all(rows.map((row) => openJson<T>(this.#key, row.ct)))

  value = async <T>(name: string) => this.#read<T>(await done(this.#store('values').get(name)))
  group = async (id: string) => this.#read<GroupRecord>(await done(this.#store('groups').get(this.#tag(id))))
  groups = async (): Promise<GroupRecord[]> => {
    const rows: Buf[] = await done(this.#store('groups').getAll())
    return Promise.all(rows.map((ct) => openJson<GroupRecord>(this.#key, ct)))
  }
  mls = async (id: string) => {
    const ct: Buf | undefined = await done(this.#store('mls').get(this.#tag(id)))
    return ct && openSealed(this.#key, ct)
  }
  keyPackage = async (reference: string) => {
    const ct: Buf | undefined = await done(this.#store('packages').get(reference))
    return ct && openSealed(this.#key, ct)
  }
  chat = async (id: ChatId) => this.#read<Chat>(await done(this.#store('chats').get(this.#tag(id))))
  chats = async (): Promise<Chat[]> => {
    const rows: Buf[] = await done(this.#store('chats').getAll())
    return Promise.all(rows.map((ct) => openJson<Chat>(this.#key, ct)))
  }
  message = async (id: string) =>
    this.#read<Message>((await done(this.#store('messages').get(this.#tag(id))))?.ct)

  /** Up to `limit` messages before `before`, in chronological order. */
  async messages(chat: ChatId, before = Infinity, limit = 60): Promise<Message[]> {
    const range = IDBKeyRange.bound([this.#tag(chat), -Infinity], [this.#tag(chat), before], false, true)
    const rows: Row[] = []
    const request = this.#store('messages').index('chat').openCursor(range, 'prev')
    await new Promise<void>((resolve, reject) => {
      request.onerror = () => reject(request.error)
      request.onsuccess = () => {
        const cursor = request.result
        if (!cursor || rows.length === limit) return resolve()
        rows.push(cursor.value)
        cursor.continue()
      }
    })
    return this.#readAll<Message>(rows.reverse())
  }

  allMessages = async (): Promise<Message[]> =>
    this.#readAll(await done(this.#store('messages').getAll()))
  expired = async (now: number): Promise<Message[]> =>
    this.#readAll(
      await done(this.#store('messages').index('expires').getAll(IDBKeyRange.upperBound(now))),
    )

  outbox = async (): Promise<OutboxItem[]> => {
    const rows: (Row & { id: number })[] = await done(this.#store('outbox').getAll())
    const items = await this.#readAll<OutboxItem>(rows)
    return items.map((item, index) => ({ ...item, id: rows[index].id }))
  }

  // ─── Downloaded files ──────────────────────────────────────────────────────

  async media(id: string): Promise<Buf | undefined> {
    const row = (await done(this.#store('media').get(this.#tag(id)))) as Row | undefined
    return row && openSealed(this.#key, row.ct)
  }

  /** Caches a file and evicts the least recently added ones beyond `limit` bytes. */
  async keepMedia(id: string, bytes: Uint8Array, limit = 500 * 1024 * 1024): Promise<void> {
    const ct = await seal(this.#key, bytes)
    const store = this.#store('media', 'readwrite')
    await done(store.put({ id: this.#tag(id), used: Date.now(), size: ct.length, ct }))
    const sizes: { key: IDBValidKey; size: number }[] = []
    const request = this.#store('media').index('used').openCursor(null, 'prev')
    await new Promise<void>((resolve) => {
      request.onerror = () => resolve()
      request.onsuccess = () => {
        const cursor = request.result
        if (!cursor) return resolve()
        sizes.push({ key: cursor.primaryKey, size: (cursor.value as { size: number }).size })
        cursor.continue()
      }
    })
    let total = 0
    for (const { key, size } of sizes) {
      total += size
      if (total > limit) await done(this.#store('media', 'readwrite').delete(key))
    }
  }
  deleteMedia = (id: string) => done(this.#store('media', 'readwrite').delete(this.#tag(id)))
}

// ─── Storage key ─────────────────────────────────────────────────────────────

/**
 * The storage key is random. Without an app lock it sits next to the data, which protects
 * against nothing but casual inspection; on desktop the operating system's key store holds it.
 * With an app lock it is wrapped by a key derived from the passphrase and exists only in memory.
 */
export interface KeyRecord {
  wrapped: string | null
  salt: string | null
  /** The bare key, if there is no app lock and no system key store. */
  bare: string | null
}

export class Vessel {
  readonly db: IDBDatabase
  readonly name: string

  constructor(db: IDBDatabase, name: string) {
    this.db = db
    this.name = name
  }

  /** Opening would create it, and an erased device should keep nothing, not even an empty database. */
  static exists = async (name = 'splince') =>
    (await indexedDB.databases()).some((database) => database.name === name)
  static open = async (name = 'splince') => new Vessel(await openDatabase(name), name)

  async read(): Promise<KeyRecord | undefined> {
    return done(this.db.transaction('plain').objectStore('plain').get('key'))
  }
  async write(record: KeyRecord): Promise<void> {
    await done(this.db.transaction('plain', 'readwrite').objectStore('plain').put(record, 'key'))
  }

  async erase(): Promise<void> {
    this.db.close()
    await new Promise<void>((resolve, reject) => {
      const request = indexedDB.deleteDatabase(this.name)
      request.onsuccess = () => resolve()
      request.onerror = () => reject(request.error)
      // Another tab still has it open; it closes on the broadcast and the deletion proceeds.
      request.onblocked = () => {}
    })
  }
}
