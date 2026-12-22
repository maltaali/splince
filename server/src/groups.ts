import { createHash } from 'node:crypto'
import { LIMITS } from '../../shared/protocol.ts'
import type { EventKind, GroupEvent, InboxItem, Result } from '../../shared/protocol.ts'
import { DAY, encode } from './db.ts'
import type { Db } from './db.ts'
import { ApiError } from './errors.ts'

/** A sync reply stops growing after this many bytes, so that slow connections make progress. */
const SYNC_BYTES = 2 * 1024 ** 2

interface Commit {
  group: string
  after: number
  body: Buffer
  info: Buffer
  add?: { device: string; welcome: Buffer }[] | undefined
  remove?: string[] | undefined
}

/**
 * Group membership and the ordered log of each group.
 * Storage only: telling connected devices about changes is the caller's job.
 */
export class Groups {
  readonly #db: Db

  constructor(db: Db) {
    this.#db = db
  }

  /** Outsiders get the same answer for foreign and for non-existent groups. */
  requireMember(group: string, device: string): void {
    if (!this.has(group, device)) throw new ApiError('forbidden')
  }

  requireAccount(group: string, account: string): void {
    if (!this.membersOf(group, account).length) throw new ApiError('forbidden')
  }

  has(group: string, device: string): boolean {
    return Boolean(this.#db.get('SELECT 1 FROM members WHERE group_id = ? AND device = ?', group, device))
  }

  members(group: string): string[] {
    return this.#db.all<{ device: string }>('SELECT device FROM members WHERE group_id = ?', group).map(({ device }) => device)
  }

  /** The devices of one account in a group. */
  membersOf(group: string, account: string): string[] {
    return this.#db.all<{ id: string }>(
      'SELECT d.id FROM devices d JOIN members m ON m.device = d.id AND m.group_id = ? WHERE d.account = ?', group, account,
    ).map(({ id }) => id)
  }

  /** The groups of a device. */
  of(device: string): string[] {
    return this.#db.all<{ id: string }>('SELECT group_id AS id FROM members WHERE device = ?', device).map(({ id }) => id)
  }

  create(group: string, device: string, info: Buffer): void {
    this.#db.transaction(() => {
      if (!this.#db.run('INSERT INTO groups (id, info) VALUES (?, ?) ON CONFLICT DO NOTHING', group, info)) {
        throw new ApiError('conflict')
      }
      this.#setMember(group, device, 0)
    })
  }

  /** What replacing the group info by one of `length` bytes adds to the database. */
  infoGrowth(group: string, length: number): number {
    const row = this.#db.get<{ length: number }>('SELECT length(info) AS length FROM groups WHERE id = ?', group)
    return Math.max(0, length - (row?.length ?? 0))
  }

  info(group: string): Result<'group.info'> {
    const row = this.#db.get<{ info: Uint8Array; last_commit: number }>('SELECT info, last_commit FROM groups WHERE id = ?', group)
    if (!row) throw new ApiError('forbidden')
    return { info: encode(row.info), lastCommit: row.last_commit }
  }

  /** Appends a commit if it builds on the latest one, together with everything it changes. */
  commit(committer: string, { group, after, body, info, add = [], remove = [] }: Commit): GroupEvent {
    const added = add.map(({ device }) => device)
    if (new Set([committer, ...added]).size !== added.length + 1 || remove.includes(committer)) throw new ApiError('bad_request')
    return this.#db.transaction(() => {
      this.requireMember(group, committer)
      const event = this.#appendCommit(group, after, body, info)
      for (const device of remove) this.#dropMember(group, device)
      for (const { device, welcome } of add) {
        if (!this.#db.get('SELECT 1 FROM devices WHERE id = ?', device)) throw new ApiError('not_found')
        this.#setMember(group, device, event.seq)
        this.#db.run(
          'INSERT INTO inbox (device, group_id, seq, body, ts) VALUES (?, ?, ?, ?, ?)', device, group, event.seq, welcome, event.ts)
      }
      this.#requireRoom(group)
      this.settle(group)
      return event
    })
  }

  /** Adds a device by its own external commit, or resets it if it was a member already. */
  join(device: string, account: string, { group, after, body, info }: Commit): GroupEvent {
    return this.#db.transaction(() => {
      this.requireAccount(group, account)
      const event = this.#appendCommit(group, after, body, info)
      this.#setMember(group, device, event.seq)
      this.#requireRoom(group)
      this.settle(group)
      return event
    })
  }

  #appendCommit(group: string, after: number, body: Buffer, info: Buffer): GroupEvent {
    const event = this.#append(group, 'commit', body)
    const accepted = this.#db.run(
      'UPDATE groups SET last_commit = last_seq, info = ? WHERE id = ? AND last_commit = ?', info, group, after)
    if (!accepted) throw new ApiError('conflict')
    return event
  }

  #append(group: string, kind: EventKind, body: Buffer): GroupEvent {
    const { seq } = this.#db.get<{ seq: number }>(
      'UPDATE groups SET last_seq = last_seq + 1 WHERE id = ? RETURNING last_seq AS seq', group)!
    const ts = Date.now()
    this.#db.run('INSERT INTO events (group_id, seq, kind, body, ts) VALUES (?, ?, ?, ?, ?)', group, seq, kind, body, ts)
    return { group, seq, kind, body: encode(body), ts }
  }

  /** Appends a message, or finds the one an earlier attempt with the same nonce produced. */
  send(group: string, device: string, body: Buffer, nonce: string): { event: GroupEvent; repeated: boolean } {
    // The random nonce is what keeps the sender from being found by hashing all member ids.
    const hash = createHash('sha256').update(`${group}\n${device}\n${nonce}`).digest()
    return this.#db.transaction(() => {
      this.requireMember(group, device)
      const receipt = this.#db.get<{ seq: number; ts: number }>('SELECT seq, ts FROM receipts WHERE hash = ?', hash)
      if (receipt) return { event: { group, kind: 'message', body: encode(body), ...receipt }, repeated: true }
      const event = this.#append(group, 'message', body)
      this.#db.run('INSERT INTO receipts (hash, group_id, seq, ts) VALUES (?, ?, ?, ?)', hash, group, event.seq, event.ts)
      return { event, repeated: false }
    })
  }

  /** Removes all devices of an account, or only the given one, and returns them. */
  leave(group: string, account: string, only?: string): string[] {
    return this.#db.transaction(() => {
      const devices = this.membersOf(group, account).filter((device) => !only || device === only)
      devices.forEach((device) => this.#dropMember(group, device))
      if (devices.length) this.settle(group)
      return devices
    })
  }

  setPush(group: string, device: string, enabled: boolean): void {
    const changed = this.#db.run('UPDATE members SET push = ? WHERE group_id = ? AND device = ?', Number(enabled), group, device)
    if (!changed) throw new ApiError('forbidden')
  }

  /** Starts, or restarts, reading after `cursor`. Any earlier welcome is obsolete. */
  #setMember(group: string, device: string, cursor: number): void {
    this.#db.run('DELETE FROM inbox WHERE device = ? AND group_id = ?', device, group)
    this.#db.run(
      `INSERT INTO members (group_id, device, cursor) VALUES (?, ?, ?)
       ON CONFLICT DO UPDATE SET cursor = excluded.cursor`, group, device, cursor)
  }

  #dropMember(group: string, device: string): void {
    this.#db.run('DELETE FROM inbox WHERE device = ? AND group_id = ?', device, group)
    this.#db.run('DELETE FROM members WHERE group_id = ? AND device = ?', group, device)
  }

  #requireRoom(group: string): void {
    if (this.members(group).length > LIMITS.groupDevices) throw new ApiError('full')
  }

  /**
   * Restores the invariants after members left or cursors moved: a group without
   * members does not exist, and events that everyone has acknowledged are gone.
   */
  settle(group: string): void {
    const { low } = this.#db.get<{ low: number | null }>('SELECT min(cursor) AS low FROM members WHERE group_id = ?', group)!
    if (low === null) this.#db.run('DELETE FROM groups WHERE id = ?', group)
    else this.#purge(group, low)
  }

  #purge(group: string, upTo: number): void {
    if (this.#db.run('UPDATE groups SET purged = ? WHERE id = ? AND purged < ?', upTo, group, upTo)) {
      this.#db.run('DELETE FROM events WHERE group_id = ? AND seq <= ?', group, upTo)
    }
  }

  ack(device: string, cursors: [group: string, seq: number][], inbox: number[]): void {
    this.#db.relaxedTransaction(() => {
      for (const id of inbox) this.#db.run('DELETE FROM inbox WHERE id = ? AND device = ?', id, device)
      for (const [group, seq] of cursors) {
        const row = this.#db.get<{ cursor: number; last: number; purged: number }>(
          `SELECT m.cursor, g.last_seq AS last, g.purged FROM members m JOIN groups g ON g.id = m.group_id
           WHERE m.group_id = ? AND m.device = ?`, group, device)
        if (!row || seq <= row.cursor) continue
        this.#db.run('UPDATE members SET cursor = ? WHERE group_id = ? AND device = ?', Math.min(seq, row.last), group, device)
        // Someone is always at or before `purged`; only when the slowest reader moves can more go.
        if (row.cursor <= row.purged) this.settle(group)
      }
    })
  }

  /** One page of everything a device has not acknowledged. */
  sync(device: string, known: [group: string, seq: number][]): Pick<Result<'sync'>, 'events' | 'inbox' | 'truncated' | 'removed' | 'more'> {
    const events: GroupEvent[] = []
    const inbox: InboxItem[] = []
    const truncated: string[] = []
    let bytes = 0
    const pageFull = () => events.length + inbox.length >= LIMITS.syncEvents || bytes >= SYNC_BYTES
    const page = () => ({ events, inbox, truncated, removed: known.flatMap(([group]) => (this.has(group, device) ? [] : group)) })

    // Welcomes first: a device cannot use the events of a group it has not joined yet.
    type InboxRow = { id: number; group_id: string; seq: number; body: Uint8Array; ts: number }
    for (const row of this.#db.iterate<InboxRow>('SELECT id, group_id, seq, body, ts FROM inbox WHERE device = ? ORDER BY id', device)) {
      if (pageFull()) return { ...page(), more: true }
      inbox.push({ id: row.id, kind: 'welcome', group: row.group_id, seq: row.seq, body: encode(row.body), ts: row.ts })
      bytes += row.body.length
    }

    const behind = this.#db.all<{ id: string; cursor: number; purged: number }>(
      `SELECT g.id, m.cursor, g.purged FROM members m JOIN groups g ON g.id = m.group_id
       WHERE m.device = ? AND g.last_seq > m.cursor`, device)
    truncated.push(...behind.filter(({ cursor, purged }) => cursor < purged).map(({ id }) => id))
    // Someone who knows more than the log contains has seen events that a restored backup lacks.
    for (const [id, seq] of known) {
      if (this.#db.get('SELECT 1 FROM groups g JOIN members m ON m.group_id = g.id WHERE g.id = ? AND m.device = ? AND g.last_seq < ?', id, device, seq)) {
        truncated.push(id)
      }
    }
    type EventRow = { seq: number; kind: EventKind; body: Uint8Array; ts: number }
    for (const { id, cursor, purged } of behind) {
      if (cursor < purged) continue
      for (const { body, ...row } of this.#db.iterate<EventRow>(
        'SELECT seq, kind, body, ts FROM events WHERE group_id = ? AND seq > ? ORDER BY seq', id, cursor)) {
        if (pageFull()) return { ...page(), more: true }
        events.push({ group: id, ...row, body: encode(body) })
        bytes += body.length
      }
    }
    return { ...page(), more: false }
  }

  /** Housekeeping for what nobody collected in time. */
  expire(retentionDays: number): void {
    const now = Date.now()
    const cutoff = now - retentionDays * DAY
    this.#db.transaction(() => {
      const stale = this.#db.all<{ id: string; upTo: number }>(
        'SELECT group_id AS id, max(seq) AS upTo FROM events WHERE ts < ? GROUP BY group_id', cutoff)
      stale.forEach(({ id, upTo }) => this.#purge(id, upTo))
      this.#db.run('DELETE FROM inbox WHERE ts < ?', cutoff)
      this.#db.run('DELETE FROM receipts WHERE ts < ?', now - DAY)
    })
  }
}
