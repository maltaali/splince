/**
 * Account state shared by a person's own devices: contacts, chats, preferences.
 *
 * A map of independent entries, each with the time it was set. Merging two copies keeps the newer
 * entry per key, so devices can change different things at the same time without losing either.
 * The server stores one encrypted copy, which is also what recovery starts from.
 */
import type { AccountId, Bytes, DeviceId, GroupId } from '../../../shared/protocol.ts'
import {
  type ChatId, type ChatPrefs, type Contact, defaultChatPrefs, defaultContact, defaultPreferences,
  type Preferences, type Profile,
} from './model.ts'

/** Key prefix → value type. */
interface Entries {
  profile: Profile
  prefs: Preferences
  [contact: `contact/${AccountId}`]: Contact
  /** What is needed to rejoin a group. `accepted` is false while it is only an invitation. */
  [group: `group/${GroupId}`]: { joinKey: Bytes; accepted: boolean }
  [chat: `chat/${ChatId}`]: ChatPrefs
  /** Time up to which a chat has been read. */
  [read: `read/${ChatId}`]: number
  /**
   * A chat was deleted: everything up to this message time goes, or all of it if we `left`.
   * Stays behind as a note for devices that were off at the time.
   */
  [cleared: `cleared/${ChatId}`]: { until: number; left: boolean }
  [device: `device/${DeviceId}`]: { name: string }
}

/** Entry value (null once deleted) and the time it was set. */
type Entry = [value: unknown, time: number]

export interface VaultData {
  /** Server revision this copy is based on. */
  rev: number
  /** Has changes the server does not know yet. */
  dirty: boolean
  entries: Record<string, Entry>
}

export const emptyVault = (): VaultData => ({ rev: 0, dirty: false, entries: {} })

export class Vault {
  readonly data: VaultData

  constructor(data: VaultData) {
    this.data = data
  }

  get<K extends keyof Entries & string>(key: K): Entries[K] | undefined {
    return (this.data.entries[key]?.[0] as Entries[K] | null) ?? undefined
  }

  set<K extends keyof Entries & string>(key: K, value: Entries[K] | null) {
    const previous = this.data.entries[key]
    if (previous && JSON.stringify(previous[0]) === JSON.stringify(value)) return
    // Never older than what it replaces, even if this device's clock is behind.
    this.data.entries[key] = [value, Math.max(Date.now(), (previous?.[1] ?? 0) + 1)]
    this.data.dirty = true
  }

  /** Takes over newer entries. Returns the keys that changed here. */
  merge(remote: Record<string, Entry>): string[] {
    const changed: string[] = []
    const mine = this.data.entries
    for (const [key, entry] of Object.entries(remote))
      if (!mine[key] || entry[1] > mine[key][1]) {
        mine[key] = entry
        changed.push(key)
      }
    this.data.dirty = Object.entries(mine).some(([key, entry]) => remote[key]?.[1] !== entry[1])
    return changed
  }

  keys = (prefix: string): string[] =>
    Object.keys(this.data.entries)
      .filter((key) => key.startsWith(prefix) && this.data.entries[key][0] !== null)
      .map((key) => key.slice(prefix.length))

  contact = (id: AccountId): Contact => ({ ...defaultContact, ...this.get(`contact/${id}`) })
  chatPrefs = (id: ChatId): ChatPrefs => ({ ...defaultChatPrefs, ...this.get(`chat/${id}`) })
  get prefs(): Preferences {
    return { ...defaultPreferences, ...this.get('prefs') }
  }
  get profile(): Profile {
    return this.get('profile') ?? { name: '', avatar: '' }
  }
}
