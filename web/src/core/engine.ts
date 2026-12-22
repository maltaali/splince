/**
 * The engine turns encrypted group logs into chats and messages, and back.
 *
 * It has no user interface and runs in pages, in the service worker and in tests. Several copies
 * may be active at once (two tabs and the worker), so every step that touches cryptographic state
 *   1. holds the `state` lock,
 *   2. reads the current records from the database,
 *   3. writes all results in a single transaction.
 * Nothing is sent to the server before the state that produced it is stored, and nothing is
 * acknowledged before its result is stored. A crash at any point is repaired by the next sync.
 */
import {
  type AccountId, type Bytes, type DeviceId, type GroupEvent, type GroupId, type InboxItem,
  type ServerPush,
} from '../../../shared/protocol.ts'
import { type Buf, b64, concat, random, randomId, text as decodeText, unb64, utf8 } from './bytes.ts'
import { cleanName, readContent } from './content.ts'
import type { Batch, Database } from './db.ts'
import { compress, decompress, download, type Uploaded, upload } from './files.ts'
import {
  backupKey, credentialOf, type Secrets, signDeletion, signWithDevice, verifyDevice,
  verifySignature, vaultKey,
} from './identity.ts'
import { Group, Identity, inspect_key_package, welcome_references } from './mls/pkg/mls.js'
import type {
  Alert, Chat, ChatId, ChatPrefs, Contact, Content, Ephemeral, FileContent, FileRef, GroupRecord,
  Mentions, Message, Notice, OutboxItem, Preferences, Preview, Profile, VisibleContent,
} from './model.ts'
import { type Network, Offline, ServerError } from './net.ts'
import {
  accountsOf, type GroupMeta, judge, type Member, parseMeta, type RawCommit, readMembers,
} from './policy.ts'
import { importKey, open, openJson, padJson, seal, sealJson } from './seal.ts'
import { emptyVault, Vault, type VaultData } from './vault.ts'

/** Receipts in larger groups would multiply traffic without being useful. */
const RECEIPT_LIMIT = 50
const KEY_PACKAGE_STOCK = 50
const KEY_REFRESH = 7 * 86_400_000
/** A ringing call older than this is a missed call. */
export const RING_TIME = 45_000
const EPHEMERAL_LABEL = 'splince ephemeral v1'

export interface Change {
  chats?: ChatId[]
  /** Message ids that were added, changed or removed. */
  messages?: { chat: ChatId; id: string }[]
  vault?: boolean
  profiles?: boolean
}

export interface EphemeralEvent {
  chat: ChatId
  group: GroupId
  account: AccountId
  device: DeviceId
  frame: Ephemeral
}

interface Snapshot {
  v: 1
  account: AccountId
  chats: Chat[]
  messages: Message[]
  profiles: Record<AccountId, Profile>
}

type Incoming =
  | { kind: 'message'; sender: number; body: Uint8Array }
  | { kind: 'own' }
  | { kind: 'leaving'; sender: number; index: number }
  | RawCommit

interface Changes {
  add?: AccountId[]
  remove?: AccountId[]
  removeDevice?: DeviceId
  meta?: Partial<GroupMeta>
}

/** Reasons an action cannot be completed, for the interface to explain. */
export class ActionError extends Error {
  readonly reason: 'unreachable' | 'not_allowed' | 'gone' | 'busy'
  constructor(reason: ActionError['reason']) {
    super(reason)
    this.reason = reason
  }
}

/** Counts towards having lost track of a group; anything else is merely somebody's bad message. */
class Undecryptable extends Error {}
/** An invitation from someone the user has blocked or does not want to hear from. */
class Unwanted extends Error {}

/** Everything one locked step reads and writes. */
interface Step {
  batch: Batch
  vault: Vault
  profiles: Record<AccountId, Profile>
  chats: Map<ChatId, Chat>
  messages: Map<string, Message | null>
  change: { chats: Set<ChatId>; messages: { chat: ChatId; id: string }[]; vault: boolean; profiles: boolean }
  alerts: Alert[]
  /** Runs after the step is stored. */
  after: (() => void)[]
}

export class Engine {
  readonly me: AccountId
  readonly secrets: Secrets
  readonly db: Database
  readonly net: Network
  onChange: (change: Change) => void = () => {}
  onAlerts: (alerts: Alert[]) => void = () => {}
  onEphemeral: (event: EphemeralEvent) => void = () => {}

  readonly #identity: Identity
  readonly #lockName: string
  /** Loaded MLS groups, valid as long as the stored version matches. */
  #loaded = new Map<GroupId, { version: string; group: Group }>()
  #failures = new Map<GroupId, number>()
  /** When we last replaced group info that a refused commit had left on the server. */
  #repaired = new Map<GroupId, number>()

  constructor(secrets: Secrets, db: Database, net: Network) {
    this.secrets = secrets
    this.me = secrets.account
    this.db = db
    this.net = net
    this.#lockName = `splince:${secrets.device}`
    this.#identity = new Identity(
      credentialOf(secrets), unb64(secrets.deviceKey), unb64(secrets.devicePrivateKey),
    )
  }

  // ─── Locked steps ──────────────────────────────────────────────────────────

  async #step<T>(work: (step: Step) => Promise<T>): Promise<T> {
    const { result, step } = await navigator.locks.request(this.#lockName, async () => {
      const step: Step = {
        batch: this.db.batch(),
        vault: new Vault((await this.db.value<VaultData>('vault')) ?? emptyVault()),
        profiles: (await this.db.value<Record<AccountId, Profile>>('profiles')) ?? {},
        chats: new Map(),
        messages: new Map(),
        change: { chats: new Set(), messages: [], vault: false, profiles: false },
        alerts: [],
        after: [],
      }
      const before = JSON.stringify(step.vault.data)
      try {
        const result = await work(step)
        for (const chat of step.chats.values()) step.batch.chat(chat)
        for (const [id, message] of step.messages)
          message ? step.batch.message(message) : step.batch.deleteMessage(id)
        if (JSON.stringify(step.vault.data) !== before) {
          step.batch.value('vault', step.vault.data)
          step.change.vault = true
        }
        if (step.change.profiles) step.batch.value('profiles', step.profiles)
        await this.db.commit(step.batch)
        return { result, step }
      } catch (error) {
        // Loaded groups may be ahead of the database now.
        this.#forgetLoaded()
        throw error
      }
    })
    const { chats, messages, vault, profiles } = step.change
    if (chats.size || messages.length || vault || profiles)
      this.onChange({ chats: [...chats], messages, vault, profiles })
    if (vault) this.#pushVaultSoon()
    if (step.alerts.length) this.onAlerts(step.alerts)
    for (const task of step.after) task()
    return result
  }

  #forgetLoaded() {
    for (const { group } of this.#loaded.values()) group.free()
    this.#loaded.clear()
  }

  async #loadGroup(record: GroupRecord): Promise<Group> {
    const cached = this.#loaded.get(record.id)
    if (cached?.version === record.version) return cached.group
    cached?.group.free()
    this.#loaded.delete(record.id)
    const state = await this.db.mls(record.id)
    if (!state) throw new Error('group state missing')
    const group = Group.load(unb64(record.id), state)
    this.#loaded.set(record.id, { version: record.version, group })
    return group
  }

  /** Stores the group and refreshes the parts of the record that follow from it. */
  #saveGroup(step: Step, record: GroupRecord, group: Group) {
    const epoch = group.epoch()
    if (epoch !== record.epoch || !record.members.length) {
      record.epoch = epoch
      record.members = readMembers(group.members())
      record.meta = parseMeta(group.meta())
      const key = b64(group.export_secret(EPHEMERAL_LABEL, 32))
      record.ephemeral = [{ epoch, key }, ...record.ephemeral].slice(0, 2)
    }
    record.version = randomId()
    step.batch.group(record, group.save())
    this.#loaded.set(record.id, { version: record.version, group })
  }

  async #chat(step: Step, id: ChatId): Promise<Chat | undefined> {
    const chat = step.chats.get(id) ?? (await this.db.chat(id))
    if (chat) this.#touch(step, chat)
    return chat
  }
  #touch(step: Step, chat: Chat) {
    step.chats.set(chat.id, chat)
    step.change.chats.add(chat.id)
  }
  #putMessage(step: Step, message: Message) {
    step.messages.set(message.id, message)
    step.change.messages.push({ chat: message.chat, id: message.id })
  }
  async #message(step: Step, id: string): Promise<Message | undefined> {
    return step.messages.has(id) ? (step.messages.get(id) ?? undefined) : this.db.message(id)
  }

  vault = async (): Promise<Vault> =>
    new Vault((await this.db.value<VaultData>('vault')) ?? emptyVault())
  profiles = async () => (await this.db.value<Record<AccountId, Profile>>('profiles')) ?? {}

  // ─── Startup ───────────────────────────────────────────────────────────────

  /** Brings this device up to date after every (re)connection. */
  async online(): Promise<void> {
    await this.sync()
    await this.pullVault()
    await this.#resumeCommits()
    await this.flush()
    await this.#refreshKeys()
  }

  handlePush = (push: ServerPush) => {
    if (push.ev === 'event') this.#queueLive(push.event)
    else if (push.ev === 'inbox') this.#background(this.sync())
    else if (push.ev === 'vault') this.#background(this.pullVault())
    else if (push.ev === 'ephemeral')
      this.#background(this.#receiveEphemeral(push.group, push.body))
  }

  /** Failures here are repaired by the next connection, so they only matter to developers. */
  #background(task: Promise<unknown>) {
    task.catch((error) => {
      if (!(error instanceof Offline)) console.warn('splince:', error)
    })
  }

  async #topUpKeyPackages(count: number) {
    const lastRenewal = (await this.db.value<number>('lastResort')) ?? 0
    const renew = Date.now() - lastRenewal > 30 * 86_400_000
    if (count >= KEY_PACKAGE_STOCK / 2 && !renew) return
    type New = { reference: Uint8Array; public: Uint8Array; private: Uint8Array }
    const packages: New[] = this.#identity.key_packages(KEY_PACKAGE_STOCK - count, false)
    const lastResort: New | undefined = renew ? this.#identity.key_packages(1, true)[0] : undefined
    await this.#step(async ({ batch }) => {
      for (const item of [...packages, ...(lastResort ? [lastResort] : [])])
        batch.keyPackage(b64(item.reference), item.private)
      if (lastResort) {
        batch.value('lastResort', Date.now())
        batch.value('lastResortReference', b64(lastResort.reference))
      }
    })
    await this.net.call('keys.upload', {
      packages: packages.map((item) => b64(item.public)),
      lastResort: lastResort && b64(lastResort.public),
    })
  }

  // ─── Receiving ─────────────────────────────────────────────────────────────

  #syncing: Promise<void> | null = null
  #syncAgain = false

  /** Fetches and processes everything new. Concurrent calls share one run. */
  sync(): Promise<void> {
    if (this.#syncing) {
      this.#syncAgain = true
      return this.#syncing
    }
    this.#syncing = (async () => {
      do {
        this.#syncAgain = false
        await this.#syncOnce()
      } while (this.#syncAgain)
    })().finally(() => (this.#syncing = null))
    return this.#syncing
  }

  async #syncOnce() {
    let keyPackages = KEY_PACKAGE_STOCK
    for (let more = true; more; ) {
      const known = Object.fromEntries((await this.db.groups()).map(({ id, seq }) => [id, seq]))
      const page = await this.net.call('sync', { known })
      for (const item of page.inbox) await this.#receiveWelcome(item)
      await this.#ingest(page.events, true)
      for (const group of page.removed) await this.#dropGroup(group)
      for (const group of page.truncated) await this.#markBroken(group)

      const cursors: Record<GroupId, number> = {}
      for (const { group, seq } of page.events) cursors[group] = Math.max(cursors[group] ?? 0, seq)
      if (page.events.length || page.inbox.length)
        await this.net.call('ack', { cursors, inbox: page.inbox.map((item) => item.id) })
      keyPackages = page.keyPackages
      more = page.more
    }
    for (const record of await this.db.groups())
      if (record.broken) await this.#recover(record)
    await this.#topUpKeyPackages(keyPackages)
  }

  #live: GroupEvent[] = []
  #liveRunning = false
  #ackTimer: ReturnType<typeof setTimeout> | undefined
  #unacked: Record<GroupId, number> = {}

  /** Events pushed over the socket are handled in arrival order; a gap falls back to `sync`. */
  #queueLive(event: GroupEvent) {
    this.#live.push(event)
    if (this.#liveRunning) return
    this.#liveRunning = true
    this.#background(
      (async () => {
        while (this.#live.length) {
          const events = this.#live.splice(0)
          if (!(await this.#ingest(events))) await this.sync()
          else for (const { group, seq } of events) this.#unacked[group] = seq
        }
      })().finally(() => {
        this.#liveRunning = false
        clearTimeout(this.#ackTimer)
        this.#ackTimer = setTimeout(() => {
          const cursors = this.#unacked
          this.#unacked = {}
          if (Object.keys(cursors).length) this.#background(this.net.call('ack', { cursors }))
        }, 800)
      }),
    )
  }

  /**
   * Processes events per group. Returns false if some could not be placed yet.
   * `complete` means the server had nothing before them, so a gap is a loss and not a delay.
   */
  async #ingest(events: GroupEvent[], complete = false): Promise<boolean> {
    const byGroup = new Map<GroupId, GroupEvent[]>()
    for (const event of events)
      byGroup.set(event.group, [...(byGroup.get(event.group) ?? []), event])
    let placed = true
    for (const [id, list] of byGroup)
      if (!(await this.#step((step) => this.#ingestGroup(step, id, list, complete)))) placed = false
    return placed
  }

  async #ingestGroup(step: Step, id: GroupId, events: GroupEvent[], complete: boolean): Promise<boolean> {
    const record = await this.db.group(id)
    if (!record || record.broken === 'lost') return false
    const chat = await this.#chat(step, record.chat)
    if (!chat) return false
    const group = await this.#loadGroup(record)
    let visible = false

    for (const event of events) {
      if (event.seq <= record.seq) continue
      if (event.seq !== record.seq + 1) {
        if (complete) record.broken = 'lost'
        this.#saveGroup(step, record, group)
        return false
      }
      record.seq = event.seq
      try {
        if (event.kind === 'commit') await this.#receiveCommit(step, chat, record, group, event)
        else if (await this.#receiveMessage(step, chat, record, group, event)) visible = true
        this.#failures.delete(id)
      } catch (error) {
        console.warn('splince: event skipped', error)
        if (event.kind === 'commit') this.#repairSoon(step, id)
        if (error instanceof Undecryptable) {
          const failures = (this.#failures.get(id) ?? 0) + 1
          this.#failures.set(id, failures)
          // One bad event is somebody else's mistake; several in a row may mean we lost track.
          // They may also be sent on purpose, so this neither stops the chat nor happens often.
          if (failures >= 3 && Date.now() - record.refreshed > 3_600_000) record.broken ||= 'suspect'
        }
      }
      if (!group.active()) {
        this.#leaveLocally(step, chat, record)
        return true
      }
    }

    this.#saveGroup(step, record, group)
    if (group.has_proposals()) step.after.push(() => this.#commitProposalsSoon(id))
    if (visible) step.after.push(() => this.#sendMarksSoon(chat.id))
    if (record.broken) step.after.push(() => this.#background(this.sync()))
    return true
  }

  #decrypt(group: Group, event: GroupEvent): Incoming {
    try {
      return group.receive(unb64(event.body))
    } catch (error) {
      throw new Undecryptable(String(error))
    }
  }

  /**
   * The server cannot tell that everyone refused a commit, and now hands out its group info.
   * Our next commit replaces it, so that members can still rejoin.
   */
  #repairSoon(step: Step, id: GroupId) {
    if (Date.now() - (this.#repaired.get(id) ?? 0) < 3_600_000) return
    this.#repaired.set(id, Date.now())
    step.after.push(() => {
      setTimeout(async () => {
        const seen = (await this.db.group(id).catch(() => undefined))?.epoch
        if (seen === undefined) return
        this.#background((async () => {
          await this.sync()
          // Somebody else's commit has already done it.
          if ((await this.db.group(id))?.epoch === seen) await this.#change(id, {})
        })())
      }, 1000 + Math.random() * 15_000)
    })
  }

  async #receiveCommit(step: Step, chat: Chat, record: GroupRecord, group: Group, event: GroupEvent) {
    record.lastCommit = event.seq
    const before = { members: record.members, meta: record.meta }
    if (record.pending?.body === event.body) {
      group.apply_commit()
      record.pending = null
      this.#applied.add(event.body)
      const members = readMembers(group.members())
      const [was, is] = [accountsOf(before.members), accountsOf(members)]
      this.#applySummary(step, chat, record, event, {
        by: this.me,
        added: is.filter((account) => !was.includes(account)),
        removed: was
          .filter((account) => !is.includes(account))
          .map((account) => ({ account, by: this.#leaving.has(account) ? account : this.me })),
        meta: parseMeta(group.meta()),
        members,
      })
      return
    }
    const incoming = this.#decrypt(group, event)
    if (incoming.kind !== 'commit') throw new Error('expected a commit')
    const summary = judge(incoming, before.members, before.meta)
    group.accept()
    record.pending = null
    const members = group.active() ? readMembers(group.members()) : before.members
    this.#applySummary(step, chat, record, event, { ...summary, members })
  }

  /** Accounts that asked to leave; lets our own commit credit the right person. */
  #leaving = new Set<AccountId>()

  #applySummary(
    step: Step, chat: Chat, record: GroupRecord, event: GroupEvent,
    change: {
      by: AccountId
      added: AccountId[]
      removed: { account: AccountId; by: AccountId }[]
      meta: GroupMeta | null
      members: Member[]
    },
  ) {
    const notices: Notice[] = []
    const { by, added, removed } = change
    const old = record.meta
    const next = change.meta ?? old
    if (chat.kind === 'group') {
      if (added.length)
        notices.push(event.seq === 1 ? { n: 'created', by } : { n: 'added', by, who: added })
      for (const gone of removed)
        notices.push(
          gone.by === gone.account
            ? { n: 'left', who: gone.account }
            : { n: 'removed', by: gone.by, who: gone.account },
        )
      if (next.name !== old.name) notices.push({ n: 'renamed', by, name: cleanName(next.name) })
      if (next.avatar !== old.avatar) notices.push({ n: 'avatar', by })
      if (`${next.admins}` !== `${old.admins}`) notices.push({ n: 'admins', by })
    } else if (chat.kind === 'direct' && removed.length) {
      notices.push({ n: 'left', who: removed[0].account })
    }
    if (next.timer !== old.timer) notices.push({ n: 'timer', by, seconds: next.timer })
    if (added.some((account) => account !== this.me)) record.greet = true
    for (const { account } of removed) this.#leaving.delete(account)
    notices.forEach((notice, index) => this.#addNotice(step, chat, event, notice, index))
    this.#mirror(chat, next, change.members)
  }

  #mirror(chat: Chat, meta: GroupMeta, members: Member[]) {
    chat.name = cleanName(meta.name)
    chat.avatar = meta.avatar
    chat.timer = meta.timer
    chat.admins = meta.admins
    if (chat.kind !== 'direct') chat.accounts = accountsOf(members)
  }

  #addNotice(step: Step, chat: Chat, event: GroupEvent, notice: Notice, index = 0) {
    const message: Message = {
      id: `${event.group}:${event.seq}:${index}`,
      chat: chat.id, group: event.group, seq: event.seq, ts: event.ts,
      sender: 'by' in notice ? notice.by : 'who' in notice ? (notice.who as string) : this.me,
      state: 'sent', body: { t: 'notice', notice }, reactions: {},
    }
    this.#putMessage(step, message)
    this.#setLast(chat, message)
  }

  #setLast(chat: Chat, message: Message) {
    if (chat.last && message.ts < chat.ts) return
    chat.last = previewOf(message)
    chat.ts = message.ts
  }

  /** Returns true for content that should be acknowledged as delivered. */
  async #receiveMessage(
    step: Step, chat: Chat, record: GroupRecord, group: Group, event: GroupEvent,
  ): Promise<boolean> {
    const incoming = this.#decrypt(group, event)
    if (incoming.kind === 'own') return false
    if (incoming.kind === 'leaving') {
      const leaving = record.members.find((member) => member.index === incoming.sender)
      if (leaving) this.#leaving.add(leaving.account)
      return false
    }
    if (incoming.kind !== 'message') throw new Error('expected a message')
    const sender = record.members.find((member) => member.index === incoming.sender)?.account
    if (!sender) throw new Error('unknown sender')
    const content = readContent(incoming.body)
    const mine = sender === this.me
    if (chat.kind === 'direct' && !mine) {
      if (step.vault.contact(sender).blocked) return false
      chat.heard = event.group
    }

    switch (content.t) {
      case 'text':
      case 'files':
      case 'once': {
        if (await this.#message(step, content.id)) return false
        // Deleted on another device of ours before it got here.
        if (event.ts <= (step.vault.get(`cleared/${chat.id}`)?.until ?? 0)) return false
        const message = this.#toMessage(chat, sender, content, event.ts)
        message.group = event.group
        message.seq = event.seq
        message.state = 'sent'
        // Sent from another device of ours: only the others may open it.
        if (mine && message.body.t === 'once') message.body.file = null
        if (message.expires && message.expires <= Date.now()) return false
        this.#putMessage(step, message)
        this.#setLast(chat, message)
        const read = step.vault.get(`read/${chat.id}`) ?? 0
        if (!mine && event.ts > read) {
          chat.unread++
          const { muted, mentionsOnly } = step.vault.chatPrefs(chat.id)
          const meant = await this.#meansMe(step, message)
          if (meant) chat.mentioned = true
          if (!muted && (meant || chat.kind !== 'group' || !mentionsOnly))
            step.alerts.push({
              chat: chat.id, message: message.id,
              kind: chat.state === 'request' ? 'request' : 'message',
            })
        }
        if (step.vault.chatPrefs(chat.id).archived && !step.vault.chatPrefs(chat.id).muted)
          step.vault.set(`chat/${chat.id}`, { ...step.vault.chatPrefs(chat.id), archived: false })
        return !mine
      }
      case 'edit': {
        const message = await this.#message(step, content.id)
        if (message?.sender !== sender || message.chat !== chat.id || (message.body.t !== 'text' && message.body.t !== 'files'))
          return false
        message.body = { ...message.body, text: content.text }
        message.edited = true
        setMentions(message, content.mentions)
        this.#putMessage(step, message)
        if (chat.last?.id === message.id) chat.last = previewOf(message)
        return false
      }
      case 'delete': {
        const message = await this.#message(step, content.id)
        if (message?.chat !== chat.id || !isWritten(message)) return false
        if (message.sender !== sender && !record.meta.admins.includes(sender)) return false
        this.#deleteEverywhere(step, chat, message)
        return false
      }
      case 'react': {
        const message = await this.#message(step, content.id)
        if (message?.chat !== chat.id || (message.body.t !== 'text' && message.body.t !== 'files')) return false
        this.#react(message, sender, content.emoji)
        this.#putMessage(step, message)
        return false
      }
      case 'opened': {
        const message = await this.#message(step, content.id)
        if (message?.chat !== chat.id || message.body.t !== 'once' || message.sender === sender) return false
        const { opened } = message.body
        if (opened.includes(sender)) return false
        message.body = { ...message.body, opened: [...opened, sender], ...(mine ? { file: null } : {}) }
        this.#putMessage(step, message)
        return false
      }
      case 'marks': {
        const marks = ((chat.marks[event.group] ??= {})[sender] ??= { d: 0, r: 0 })
        const limit = (value: number) => Math.min(value, event.seq)
        marks.d = Math.max(marks.d, limit(content.delivered))
        marks.r = Math.max(marks.r, limit(content.read))
        return false
      }
      case 'profile': {
        step.profiles[sender] = { name: content.name, avatar: content.avatar, ...(content.bio ? { bio: content.bio } : {}) }
        step.change.profiles = true
        return false
      }
      case 'names': {
        // Whoever may add people may introduce them. Their own profile replaces this as soon as it arrives.
        if (!record.meta.admins.includes(sender)) return false
        for (const [account, name] of Object.entries(content.names))
          if (record.members.some((member) => member.account === account))
            step.profiles[account] ??= { name, avatar: '' }
        step.change.profiles = true
        return false
      }
      case 'call': {
        const existing = await this.#message(step, content.id)
        if (content.state === 'ring') {
          if (existing) return false
          const message: Message = {
            id: content.id, chat: chat.id, group: event.group, seq: event.seq, ts: event.ts,
            sender, state: 'sent', body: { t: 'call', seconds: null }, reactions: {},
          }
          this.#putMessage(step, message)
          this.#setLast(chat, message)
          if (!mine && Date.now() - event.ts < RING_TIME && chat.state === 'active')
            step.alerts.push({ chat: chat.id, message: message.id, kind: 'call' })
          return !mine
        }
        if (existing?.body.t !== 'call' || existing.chat !== chat.id || existing.sender !== sender) return false
        const ringing = existing.body.seconds === null
        existing.body.seconds = Math.max(existing.body.seconds ?? 0, content.seconds)
        this.#putMessage(step, existing)
        if (!mine && ringing && existing.body.seconds === 0) chat.unread++
        return false
      }
    }
    return false
  }

  #toMessage(chat: Chat, sender: AccountId, content: VisibleContent, ts: number): Message {
    const ttl = content.ttl ?? 0
    return {
      id: content.id, chat: chat.id, group: null, seq: null, ts, sender, state: 'pending',
      body:
        content.t === 'text' ? { t: 'text', text: content.text }
        : content.t === 'files' ? { t: 'files', files: content.files, text: content.text }
        : { t: 'once', file: content.file, kind: onceKind(content.file), opened: [] },
      ...(content.t !== 'once' && content.reply ? { reply: content.reply } : {}),
      ...(content.t !== 'once' && content.forwarded ? { forwarded: true } : {}),
      ...(content.t !== 'once' && content.mentions ? { mentions: content.mentions } : {}),
      ...(ttl > 0 ? { expires: ts + ttl * 1000 } : {}),
      reactions: {},
    }
  }

  /** Whether a message mentions us or answers something we wrote. */
  async #meansMe(step: Step, { mentions, reply }: Message): Promise<boolean> {
    if (mentions?.[this.me]) return true
    return !!reply && (await this.#message(step, reply))?.sender === this.me
  }

  #react(message: Message, account: AccountId, emoji: string) {
    for (const [existing, accounts] of Object.entries(message.reactions)) {
      message.reactions[existing] = accounts.filter((other) => other !== account)
      if (!message.reactions[existing].length) delete message.reactions[existing]
    }
    if (emoji) (message.reactions[emoji] ??= []).push(account)
  }

  #deleteEverywhere(step: Step, chat: Chat, message: Message) {
    this.#dropMedia(step, message)
    message.body = { t: 'deleted' }
    message.reactions = {}
    delete message.reply
    delete message.forwarded
    delete message.mentions
    delete message.edited
    this.#putMessage(step, message)
    if (chat.last?.id === message.id) chat.last = previewOf(message)
  }

  #dropMedia(step: Step, message: Message) {
    if (message.body.t !== 'files') return
    const blobs = message.body.files.map((file) => file.blob)
    step.after.push(() => blobs.forEach((blob) => this.#background(this.db.deleteMedia(blob))))
  }

  // ─── Joining and leaving ───────────────────────────────────────────────────

  async #receiveWelcome(item: InboxItem) {
    await this.#step(async (step) => {
      if (await this.db.group(item.group)) return
      // Anyone can put anything here, so nothing in it may stop the rest of the sync.
      // Only this device withdraws: another one of ours may well be able to use its welcome.
      const refuse = (error: unknown) => {
        console.warn('splince: welcome refused', error)
        const everywhere = error instanceof Unwanted
        step.after.push(() =>
          this.#background(this.net.call('group.leave', { group: item.group, ...(everywhere ? {} : { device: true }) })),
        )
      }
      let welcome: Buf
      let references: Uint8Array[]
      try {
        welcome = unb64(item.body)
        references = welcome_references(welcome)
      } catch (error) {
        return refuse(error)
      }
      for (const reference of references.map(b64)) {
        const keyPackage = await this.db.keyPackage(reference)
        if (!keyPackage) continue
        try {
          const group = Group.join(keyPackage, welcome)
          if (b64(group.id()) !== item.group) throw new Error('welcome for another group')
          const inviter = group.invited_by()
          await this.#addJoinedGroup(step, group, item.seq, inviter)
        } catch (error) {
          refuse(error)
        }
        if (reference !== (await this.db.value('lastResortReference')))
          step.batch.deleteKeyPackage(reference)
        return
      }
      refuse('no matching key package')
    })
  }

  /** Validates a freshly joined group and creates or extends its chat. */
  async #addJoinedGroup(step: Step, group: Group, seq: number, inviter?: number) {
    const members = readMembers(group.members())
    const meta = parseMeta(group.meta())
    const accounts = accountsOf(members)
    const others = accounts.filter((account) => account !== this.me)
    if (!accounts.includes(this.me)) throw new Error('not a member')
    if (meta.kind === 'direct' && others.length !== 1) throw new Error('not a direct chat')
    if (meta.kind === 'self' && others.length) throw new Error('note to self with company')

    const id = b64(group.id())
    const by = members.find((member) => member.index === inviter)?.account
    const peer = meta.kind === 'direct' ? others[0] : undefined
    if (peer && step.vault.contact(peer).blocked) throw new Unwanted('blocked')
    if (by && by !== this.me && step.vault.contact(by).blocked) throw new Unwanted('blocked')

    const chatId = meta.kind === 'self' ? 'self' : peer ? `d:${peer}` : `g:${id}`
    const accepted =
      meta.kind === 'self' || by === this.me ||
      (peer ? step.vault.contact(peer).accepted : step.vault.get(`group/${id}`)?.accepted) ||
      (!peer && !!by && step.vault.contact(by).accepted)

    // Known groups come through here again when a device rejoins them.
    const stranger = peer ?? by
    if (!accepted && stranger && !step.vault.get(`group/${id}`) && !(await this.#mayWrite(step, stranger)))
      throw new Unwanted('not expected')

    const record: GroupRecord = {
      id, chat: chatId, version: '', seq, lastCommit: seq, epoch: -1, meta, members: [],
      ephemeral: [], pending: null, greet: true, broken: false, marks: { delivered: 0, read: 0 },
      refreshed: Date.now(),
    }
    this.#saveGroup(step, record, group)
    step.vault.set(`group/${id}`, { joinKey: meta.joinKey, accepted: !!accepted })

    const chat = (await this.#chat(step, chatId)) ?? this.#newChat(chatId, meta.kind, peer)
    const fresh = !chat.groups.length
    if (!chat.groups.includes(id)) chat.groups.push(id)
    if (fresh || chat.state === 'left') chat.state = accepted ? 'active' : 'request'
    if (by && !accepted) chat.invitedBy = by
    this.#mirror(chat, meta, members)
    this.#touch(step, chat)
    if (accepted) step.after.push(() => this.#background(this.#greet(id)))
    if (!accepted && meta.kind === 'group' && by)
      step.alerts.push({ chat: chatId, message: '', kind: 'request' })
  }

  /** Whether someone we have not accepted yet may ask to be, see `Preferences.reach`. */
  async #mayWrite(step: Step, account: AccountId): Promise<boolean> {
    const { reach } = step.vault.prefs
    if (reach === 'everyone' || step.vault.contact(account).accepted) return true
    return reach === 'groups' && (await this.db.chats()).some(
      (chat) => chat.kind === 'group' && chat.state === 'active' && chat.accounts.includes(account),
    )
  }

  #newChat(id: ChatId, kind: Chat['kind'], peer?: AccountId): Chat {
    return {
      id, kind, state: 'active', groups: [], peer, name: '', avatar: '', timer: 0, admins: [],
      accounts: peer ? [this.me, peer] : [this.me], last: null, ts: Date.now(), unread: 0, marks: {},
    }
  }

  #leaveLocally(step: Step, chat: Chat, record: GroupRecord) {
    step.batch.deleteGroup(record.id)
    this.#loaded.get(record.id)?.group.free()
    this.#loaded.delete(record.id)
    step.vault.set(`group/${record.id}`, null)
    chat.groups = chat.groups.filter((group) => group !== record.id)
    delete chat.marks[record.id]
    if (!chat.groups.length && chat.kind === 'group') chat.state = 'left'
    this.#touch(step, chat)
  }

  #dropGroup(id: GroupId) {
    return this.#step(async (step) => {
      const record = await this.db.group(id)
      const chat = record && (await this.#chat(step, record.chat))
      if (record && chat) this.#leaveLocally(step, chat, record)
    })
  }

  #markBroken(id: GroupId) {
    return this.#step(async ({ batch }) => {
      const record = await this.db.group(id)
      if (record) batch.group({ ...record, broken: 'lost', version: randomId() })
    })
  }

  /** Rejoins a broken group. If that is impossible, a merely suspected one carries on as it is. */
  async #recover(record: GroupRecord) {
    try {
      await this.#rejoin(record.id, record.meta.joinKey, true)
    } catch (error) {
      if (error instanceof Offline) throw error
      console.warn('splince: could not rejoin', error)
      if (record.broken !== 'suspect') return // The next sync tries again.
      await this.#step(async ({ batch }) => {
        const current = await this.db.group(record.id)
        if (current?.broken === 'suspect')
          batch.group({ ...current, broken: false, refreshed: Date.now(), version: randomId() })
      })
    }
  }

  /**
   * Joins by external commit: on a new or recovered device, or after losing track of a group.
   * Works while everyone else is offline.
   */
  async #rejoin(id: GroupId, joinKey: Bytes, lostTrack = false): Promise<void> {
    const key = await importKey(unb64(joinKey))
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        const { info, lastCommit } = await this.net.call('group.info', { group: id })
        const join = Group.join_external(this.#identity, await open(key, unb64(info)))
        const { seq } = await this.net.call('group.join', {
          group: id, after: lastCommit, body: b64(join.commit),
          info: b64(await seal(key, join.groupInfo)),
        })
        const group = join.take_group()
        await this.#step(async (step) => {
          try {
            await this.#addJoinedGroup(step, group, seq)
          } catch (error) {
            console.warn('splince: group abandoned', error)
            step.vault.set(`group/${id}`, null)
            step.after.push(() => this.#background(this.net.call('group.leave', { group: id })))
            return
          }
          this.#failures.delete(id)
          if (!lostTrack) return
          const chat = step.chats.values().next().value!
          delete chat.marks[id]
          // What was encrypted for the lost state cannot be read by anyone; encrypt it again.
          for (const { sealed, ...item } of await this.db.outbox())
            if (sealed?.group === id) step.batch.outbox({ ...item, nonce: randomId() })
          this.#addNotice(step, chat, { group: id, seq, ts: Date.now(), kind: 'commit', body: '' }, { n: 'gap' })
        })
        return
      } catch (error) {
        if (!(error instanceof ServerError)) throw error
        if (error.code === 'conflict') continue
        if (error.code === 'not_found' || error.code === 'forbidden')
          return this.#step(async (step) => {
            const record = await this.db.group(id)
            const chat = record && (await this.#chat(step, record.chat))
            if (record && chat) this.#leaveLocally(step, chat, record)
            else step.vault.set(`group/${id}`, null)
          })
        throw error
      }
    }
  }

  // ─── Changing groups ───────────────────────────────────────────────────────

  /**
   * Commits a change. The server accepts one commit at a time per group; if someone else was
   * faster, their commit is processed first and ours is built again on top of it.
   */
  async #change(id: GroupId, changes: Changes): Promise<void> {
    const claims = await this.#claim(changes.add ?? [], id)
    for (let attempt = 0; attempt < 8; attempt++) {
      const prepared = await this.#step(async (step) => {
        const record = await this.db.group(id)
        if (!record) throw new ActionError('gone')
        if (record.broken || record.pending) return record.pending ? 'wait' : 'broken'
        // The others would refuse the commit; checking here keeps us from diverging from them.
        const restricted = changes.meta || changes.remove?.length || changes.add?.some((a) => a !== this.me)
        if (restricted && record.meta.kind === 'group' && !record.meta.admins.includes(this.me))
          throw new ActionError('not_allowed')
        const group = await this.#loadGroup(record)
        const add = claims.filter(
          (claim) => !record.members.some((member) => member.device === claim.device),
        )
        const remove = record.members.filter(
          (member) =>
            changes.remove?.includes(member.account) || member.device === changes.removeDevice,
        )
        const proposals = group.has_proposals()
        const meta = changes.meta && { ...record.meta, ...changes.meta }
        const requested = changes.add?.length || changes.remove?.length || changes.removeDevice
        if (requested && !add.length && !remove.length && !proposals) return 'done'
        const result: { commit: Uint8Array; welcome: Uint8Array | null; groupInfo: Uint8Array } =
          group.commit(this.#identity, {
            add: add.map((claim) => claim.keyPackage),
            remove: remove.map((member) => member.index),
            meta: meta ? utf8(JSON.stringify(meta)) : null,
          })
        const joinKey = await importKey(unb64(record.meta.joinKey))
        record.pending = {
          after: record.lastCommit,
          body: b64(result.commit),
          info: b64(await seal(joinKey, result.groupInfo)),
          add: add.map(({ device }) => ({ device, welcome: b64(result.welcome!) })),
          remove: [
            ...remove.map((member) => member.device),
            ...record.members.filter((m) => this.#leaving.has(m.account)).map((m) => m.device),
          ],
        }
        record.refreshed = Date.now()
        this.#saveGroup(step, record, group)
        return record.pending
      })
      if (prepared === 'done') return
      if (prepared === 'broken') {
        await this.sync()
        continue
      }
      if (prepared === 'wait') {
        await this.#submitPending(id)
        continue
      }
      if (await this.#submitPending(id)) return
    }
    throw new ActionError('busy')
  }

  /** Hands a prepared commit to the server. Returns whether it became part of the log. */
  async #submitPending(id: GroupId): Promise<boolean> {
    const pending = (await this.db.group(id))?.pending
    if (!pending) return true
    try {
      await this.net.call('group.commit', { group: id, ...pending })
      await this.sync()
      this.#applied.delete(pending.body)
      return true
    } catch (error) {
      if (!(error instanceof ServerError)) throw error
      if (error.code !== 'conflict') {
        await this.#discard(id)
        throw new ActionError(error.code === 'full' ? 'busy' : 'gone')
      }
    }
    // Either someone else was faster, or an earlier attempt of ours did arrive.
    await this.sync()
    if (this.#applied.delete(pending.body)) return true
    await this.#discard(id)
    return false
  }

  /** Bodies of our commits that came back through the log. */
  #applied = new Set<Bytes>()

  #discard(id: GroupId) {
    return this.#step(async (step) => {
      const record = await this.db.group(id)
      if (!record?.pending) return
      const group = await this.#loadGroup(record)
      group.discard_commit()
      record.pending = null
      this.#saveGroup(step, record, group)
    })
  }

  /** After a restart: commits whose fate is unknown are submitted again. */
  async #resumeCommits() {
    for (const record of await this.db.groups())
      if (record.pending) await this.#submitPending(record.id).catch(() => {})
      else if ((await this.#hasProposals(record.id)) === true) this.#commitProposalsSoon(record.id)
  }

  #hasProposals = (id: GroupId) =>
    this.#step(async () => {
      const record = await this.db.group(id)
      return !!record && !record.broken && (await this.#loadGroup(record)).has_proposals()
    })

  /** Whoever is online first carries out a member's wish to leave. The delay avoids a stampede. */
  #commitProposalsSoon(id: GroupId) {
    setTimeout(() => {
      this.#background(
        (async () => {
          await this.sync()
          if (await this.#hasProposals(id)) await this.#change(id, {})
        })(),
      )
    }, 300 + Math.random() * 3000)
  }

  /** Replacing our keys now and then locks out anyone who may have copied them. */
  async #refreshKeys() {
    const due = (await this.db.groups()).filter(
      (record) => !record.broken && Date.now() - record.refreshed > KEY_REFRESH,
    )
    for (const record of due.slice(0, 5)) await this.#change(record.id, {})
  }

  /** Fetches and verifies key packages for all devices of the given accounts. */
  async #claim(accounts: AccountId[], group?: GroupId) {
    const present = group ? ((await this.db.group(group))?.members ?? []) : []
    const claims: { account: AccountId; device: DeviceId; keyPackage: Buf }[] = []
    for (const account of new Set(accounts)) {
      const exclude = [
        ...present.filter((member) => member.account === account).map((member) => member.device),
        ...(account === this.me ? [this.secrets.device] : []),
      ]
      const { devices } = await this.net.call('keys.claim', { account, exclude })
      for (const { device, keyPackage } of devices) {
        const bytes = unb64(keyPackage)
        const raw: { credential: Uint8Array; key: Uint8Array } = inspect_key_package(bytes)
        const verified = verifyDevice(raw.credential, raw.key)
        // The id is the key's fingerprint, so a server handing out foreign keys is caught here.
        if (verified.account !== account || verified.device !== device)
          throw new Error('server returned a key of someone else')
        claims.push({ account, device, keyPackage: bytes })
      }
      if (account !== this.me && !devices.length) throw new ActionError('unreachable')
    }
    return claims
  }

  /** Creates a group on the server and adds the given accounts and our other devices. */
  async #create(chatId: ChatId | null, meta: Omit<GroupMeta, 'v' | 'joinKey'>, accounts: AccountId[]) {
    if (accounts.includes(this.me)) throw new ActionError('not_allowed')
    const full: GroupMeta = { ...meta, v: 1, joinKey: b64(random(32)) }
    const id = randomId()
    const chat = chatId ?? `g:${id}`
    // The first commit below publishes the real group info; nobody can join before that.
    await this.net.call('group.create', { group: id, info: randomId() })
    await this.#step(async (step) => {
      const group = Group.create(this.#identity, unb64(id), utf8(JSON.stringify(full)))
      const record: GroupRecord = {
        id, chat, version: '', seq: 0, lastCommit: 0, epoch: -1, meta: full, members: [],
        ephemeral: [], pending: null, greet: true, broken: false,
        marks: { delivered: 0, read: 0 }, refreshed: Date.now(),
      }
      this.#saveGroup(step, record, group)
      const existing = (await this.#chat(step, chat)) ?? this.#newChat(chat, meta.kind, accounts[0])
      if (meta.kind !== 'direct') delete existing.peer
      existing.groups.push(id)
      this.#mirror(existing, full, record.members)
      this.#touch(step, existing)
      step.vault.set(`group/${id}`, { joinKey: full.joinKey, accepted: true })
    })
    try {
      await this.#change(id, { add: [this.me, ...accounts] })
    } catch (error) {
      if (!(error instanceof Offline)) {
        await this.net.call('group.leave', { group: id }).catch(() => {})
        await this.#dropGroup(id)
      }
      throw error
    }
    const known = await this.profiles()
    const names = Object.fromEntries(
      accounts.filter((account) => known[account]?.name).map((account) => [account, known[account].name]),
    )
    if (meta.kind === 'group' && Object.keys(names).length)
      await this.#sendNow(id, { t: 'names', names })
    return chat
  }

  // ─── Sending ───────────────────────────────────────────────────────────────

  /** Encrypts and stores the new ratchet state, so a key can never be used twice. */
  async #encrypt(id: GroupId, content: Content, also?: (step: Step, body: Bytes) => void): Promise<Bytes> {
    for (let attempt = 0; attempt < 4; attempt++) {
      const body = await this.#step(async (step) => {
        const record = await this.db.group(id)
        if (!record) throw new ActionError('gone')
        if (record.broken || record.pending) return null
        const group = await this.#loadGroup(record)
        if (group.has_proposals()) return null
        const sealed = b64(group.encrypt(this.#identity, padJson(content)))
        this.#saveGroup(step, record, group)
        also?.(step, sealed)
        return sealed
      })
      if (body) return body
      // Someone is leaving or a commit is in flight; both have to settle first.
      if ((await this.db.group(id))?.pending) await this.#submitPending(id)
      else if (await this.#hasProposals(id)) await this.#change(id, {})
      else await this.sync()
    }
    throw new ActionError('busy')
  }

  /** For protocol messages whose loss does no harm. */
  async #sendNow(id: GroupId, content: Content) {
    const body = await this.#encrypt(id, content)
    await this.net.call('group.send', { group: id, body, nonce: randomId() })
  }

  async #greet(id: GroupId) {
    const record = await this.db.group(id)
    if (!record?.greet || record.meta.kind === 'self') return
    await this.#sendNow(id, { t: 'profile', ...(await this.vault()).profile })
    await this.#step(async ({ batch }) => {
      const current = await this.db.group(id)
      if (current) batch.group({ ...current, greet: false })
    })
  }

  /**
   * The group a chat sends to. Two people writing first at the same moment create two groups, and
   * somebody who turned us away earlier has left theirs without a word: use the one they write to.
   */
  async #preferredGroup(chat: Chat): Promise<GroupId | undefined> {
    const records = await Promise.all(chat.groups.map((id) => this.db.group(id)))
    const usable = records
      .filter((record) => {
        if (!record || record.broken) return false
        return !chat.peer || record.members.some((member) => member.account === chat.peer)
      })
      .map((record) => record!.id)
      .sort()
    return chat.heard && usable.includes(chat.heard) ? chat.heard : usable[0]
  }

  async #ensureGroup(chatId: ChatId): Promise<GroupId> {
    const chat = await this.db.chat(chatId)
    if (!chat) throw new ActionError('gone')
    const existing = await this.#preferredGroup(chat)
    if (existing) return existing
    if (chat.kind === 'group') throw new ActionError('gone')
    const { timer } = (await this.vault()).prefs
    const accounts = chat.peer ? [chat.peer] : []
    await this.#create(
      chatId, { kind: chat.kind, name: '', avatar: '', admins: [], timer: chat.timer || timer }, accounts,
    )
    return (await this.#preferredGroup((await this.db.chat(chatId))!))!
  }

  #flushing: Promise<void> | null = null
  #flushAgain = false

  /** Sends everything in the outbox, in order. Only one tab does this at a time. */
  flush(): Promise<void> {
    if (this.#flushing) {
      this.#flushAgain = true
      return this.#flushing
    }
    this.#flushing = (async () => {
      do {
        this.#flushAgain = false
        await navigator.locks.request(`${this.#lockName}:outbox`, () => this.#flushOnce())
      } while (this.#flushAgain)
    })().finally(() => (this.#flushing = null))
    return this.#flushing
  }

  async #flushOnce() {
    const blocked = new Set<ChatId>()
    for (const item of await this.db.outbox()) {
      if (blocked.has(item.chat)) continue
      try {
        await this.#sendItem(item)
      } catch (error) {
        if (error instanceof Offline) throw error
        if (error instanceof ServerError && error.code === 'rate_limited') {
          blocked.add(item.chat)
          setTimeout(() => this.#background(this.flush()), 3000)
          continue
        }
        console.warn('splince: message not sent', error)
        blocked.add(item.chat)
        await this.#settle(item, 'failed')
      }
    }
  }

  async #sendItem(item: OutboxItem) {
    if (!item.sealed) {
      const group = await this.#ensureGroup(item.chat)
      await this.#greet(group)
      await this.#encrypt(group, item.content, (step, body) => {
        item.sealed = { group, body }
        step.batch.outbox(item)
      })
    }
    const { group, body } = item.sealed!
    const { seq, ts } = await this.net.call('group.send', {
      group, body, nonce: item.nonce, ...(item.notify ? { notify: item.notify } : {}),
    })
    await this.#settle(item, 'sent', { group, seq, ts })
  }

  /** Removes an item from the outbox and records what became of its message. */
  async #settle(
    item: OutboxItem, state: 'sent' | 'failed', at?: { group: GroupId; seq: number; ts: number },
  ) {
    await this.#step(async (step) => {
      step.batch.deleteOutbox(item.id!)
      const { content } = item
      if (!('id' in content) || !['text', 'files', 'once', 'call'].includes(content.t)) return
      const message = await this.#message(step, content.id)
      if (!message || message.state !== 'pending') return
      message.state = state
      if (at) {
        // Sent, so it is no longer needed for another try.
        if (message.body.t === 'once') message.body = { ...message.body, file: null }
        if (message.expires) message.expires += at.ts - message.ts
        message.group = at.group
        message.seq = at.seq
        message.ts = at.ts
        const chat = await this.#chat(step, item.chat)
        if (chat?.last?.id === message.id) chat.ts = at.ts
      }
      this.#putMessage(step, message)
    })
  }

  #enqueue(step: Step, chat: ChatId, content: Content, notify?: OutboxItem['notify']) {
    step.batch.outbox({ chat, content, nonce: randomId(), ...(notify ? { notify } : {}) })
    step.after.push(() => this.#background(this.flush()))
  }

  async send(
    chatId: ChatId, draft: Pick<FileContent, 'text' | 'reply' | 'forwarded' | 'mentions'> & { files?: FileRef[]; once?: FileRef },
  ): Promise<string> {
    return this.#step(async (step) => {
      const chat = await this.#chat(step, chatId)
      if (!chat || chat.state === 'left') throw new ActionError('gone')
      const basic = { id: randomId(), ...(chat.timer ? { ttl: chat.timer } : {}) }
      const common = {
        ...basic, text: draft.text,
        ...(draft.reply ? { reply: draft.reply } : {}),
        ...(draft.forwarded ? { forwarded: true as const } : {}),
        ...(draft.mentions ? { mentions: draft.mentions } : {}),
      }
      const content: VisibleContent = draft.once
        ? { t: 'once', file: draft.once, ...basic }
        : draft.files?.length ? { t: 'files', files: draft.files, ...common } : { t: 'text', ...common }
      // Strictly after what is on screen, even if this device's clock is behind.
      const message = this.#toMessage(chat, this.me, content, Math.max(Date.now(), chat.ts + 1))
      this.#putMessage(step, message)
      this.#setLast(chat, message)
      this.#enqueue(step, chatId, content, 'message')
      if (chat.state === 'request') this.#accept(step, chat)
      if (chat.peer && !step.vault.contact(chat.peer).accepted)
        step.vault.set(`contact/${chat.peer}`, { ...step.vault.contact(chat.peer), accepted: true })
      return content.id
    })
  }

  retry(messageId: string) {
    return this.#step(async (step) => {
      const message = await this.#message(step, messageId)
      if (message?.state !== 'failed') return
      const { body, id, reply, forwarded, mentions } = message
      if (body.t !== 'text' && body.t !== 'files' && !(body.t === 'once' && body.file)) return
      const chat = await this.db.chat(message.chat)
      message.state = 'pending'
      this.#putMessage(step, message)
      const basic = { id, ...(chat?.timer ? { ttl: chat.timer } : {}) }
      const content: VisibleContent = body.t === 'once'
        ? { t: 'once', file: body.file!, ...basic }
        : { ...body, ...basic, ...(reply ? { reply } : {}), ...(forwarded ? { forwarded } : {}), ...(mentions ? { mentions } : {}) }
      this.#enqueue(step, message.chat, content, 'message')
    })
  }

  /**
   * Gives up a view-once file: afterwards nothing on this device can open it again. The caller has
   * already downloaded it, so a failed download costs nothing and a crash cannot show it twice.
   */
  markOpened(messageId: string) {
    return this.#step(async (step) => {
      const message = await this.#message(step, messageId)
      if (message?.body.t !== 'once' || !message.body.file || message.sender === this.me) return false
      message.body = { ...message.body, file: null, opened: [...message.body.opened, this.me] }
      this.#putMessage(step, message)
      this.#enqueue(step, message.chat, { t: 'opened', id: messageId })
      return true
    })
  }

  edit(messageId: string, text: string, mentions?: Mentions) {
    return this.#step(async (step) => {
      const message = await this.#message(step, messageId)
      if (message?.sender !== this.me || (message.body.t !== 'text' && message.body.t !== 'files')) return
      message.body = { ...message.body, text }
      message.edited = true
      setMentions(message, mentions)
      this.#putMessage(step, message)
      const chat = await this.#chat(step, message.chat)
      if (chat?.last?.id === messageId) chat.last = previewOf(message)
      this.#enqueue(step, message.chat, { t: 'edit', id: messageId, text, ...(mentions ? { mentions } : {}) })
    })
  }

  react(messageId: string, emoji: string) {
    return this.#step(async (step) => {
      const message = await this.#message(step, messageId)
      if (!message) return
      const next = message.reactions[emoji]?.includes(this.me) ? '' : emoji
      this.#react(message, this.me, next)
      this.#putMessage(step, message)
      this.#enqueue(step, message.chat, { t: 'react', id: messageId, emoji: next })
    })
  }

  /** `everyone` asks all other devices to delete too. They comply, but cannot be forced to. */
  remove(messageIds: string[], everyone: boolean) {
    return this.#step(async (step) => {
      for (const id of messageIds) {
        const message = await this.#message(step, id)
        const chat = message && (await this.#chat(step, message.chat))
        if (!message || !chat) continue
        if (everyone) {
          this.#deleteEverywhere(step, chat, message)
          this.#enqueue(step, chat.id, { t: 'delete', id })
        } else await this.#erase(step, chat, message)
      }
    })
  }

  async #erase(step: Step, chat: Chat, message: Message) {
    this.#dropMedia(step, message)
    step.messages.set(message.id, null)
    step.change.messages.push({ chat: chat.id, id: message.id })
    if (chat.last?.id !== message.id) return
    const rest = await this.db.messages(chat.id, Infinity, 30)
    const previous = rest.reverse().find((other) => step.messages.get(other.id) !== null)
    chat.last = previous ? previewOf(previous) : null
  }

  /** Erases messages whose time is up. */
  async sweep() {
    const expired = await this.db.expired(Date.now())
    if (!expired.length) return
    await this.#step(async (step) => {
      for (const message of expired) {
        const chat = await this.#chat(step, message.chat)
        if (chat) await this.#erase(step, chat, message)
        else step.messages.set(message.id, null)
      }
    })
  }

  // ─── Receipts ──────────────────────────────────────────────────────────────

  async markRead(chatId: ChatId) {
    const chat = await this.db.chat(chatId)
    if (!chat) return
    const read = (await this.vault()).get(`read/${chatId}`) ?? 0
    if (!chat.unread && read >= chat.ts) return
    await this.#step(async (step) => {
      const current = await this.#chat(step, chatId)
      if (!current) return
      current.unread = 0
      delete current.mentioned
      step.vault.set(`read/${chatId}`, Math.max(current.ts, read))
    })
    this.#sendMarksSoon(chatId)
  }

  #markTimers = new Map<ChatId, ReturnType<typeof setTimeout>>()
  #sendMarksSoon(chatId: ChatId) {
    clearTimeout(this.#markTimers.get(chatId))
    this.#markTimers.set(
      chatId, setTimeout(() => this.#background(this.sendMarks(chatId)), 400),
    )
  }

  /** Tells senders how far we have received and, if enabled, read. */
  async sendMarks(chatId: ChatId) {
    const chat = await this.db.chat(chatId)
    // Strangers learn nothing before their request is accepted, not even that it arrived.
    if (chat?.state !== 'active' || chat.kind === 'self' || chat.accounts.length > RECEIPT_LIMIT) return
    const { readReceipts } = (await this.vault()).prefs
    for (const id of chat.groups) {
      const record = await this.db.group(id)
      if (!record || record.broken) continue
      const delivered = record.seq
      const read = readReceipts && !chat.unread ? record.seq : record.marks.read
      const news = await this.#hasNews(chatId, id, record.marks)
      if (!news.delivered && !(news.read && read > record.marks.read)) continue
      await this.#step(async ({ batch }) => {
        const current = await this.db.group(id)
        if (current) batch.group({ ...current, marks: { delivered, read } })
      })
      await this.#sendNow(id, { t: 'marks', delivered, read })
    }
  }

  /** Whether someone else's message lies beyond what we last confirmed. */
  async #hasNews(chat: ChatId, group: GroupId, marks: GroupRecord['marks']) {
    const recent = (await this.db.messages(chat, Infinity, 40)).filter(
      (message) => message.group === group && message.sender !== this.me && message.body.t !== 'notice',
    )
    const latest = Math.max(0, ...recent.map((message) => message.seq ?? 0))
    return { delivered: latest > marks.delivered, read: latest > marks.read }
  }

  // ─── Chats and people ──────────────────────────────────────────────────────

  /** Opens a direct chat. Nothing is sent until the first message. */
  startDirect(peer: AccountId): Promise<ChatId> {
    const id: ChatId = peer === this.me ? 'self' : `d:${peer}`
    return this.#step(async (step) => {
      const chat =
        (await this.#chat(step, id)) ??
        this.#newChat(id, peer === this.me ? 'self' : 'direct', peer === this.me ? undefined : peer)
      if (chat.kind === 'direct' && !chat.groups.length && !chat.timer)
        chat.timer = step.vault.prefs.timer
      this.#touch(step, chat)
      if (step.vault.contact(peer).blocked)
        step.vault.set(`contact/${peer}`, { ...step.vault.contact(peer), blocked: false })
      return id
    })
  }

  async createGroup(name: string, avatar: string, accounts: AccountId[]): Promise<ChatId> {
    const { timer } = (await this.vault()).prefs
    return this.#create(null, { kind: 'group', name, avatar, admins: [this.me], timer }, accounts)
  }

  async #groupOf(chatId: ChatId): Promise<GroupId> {
    const chat = await this.db.chat(chatId)
    const id = chat && (await this.#preferredGroup(chat))
    if (!id) throw new ActionError('gone')
    return id
  }

  async addPeople(chatId: ChatId, accounts: AccountId[]) {
    const id = await this.#groupOf(chatId)
    await this.#change(id, { add: accounts })
    const known = await this.profiles()
    const names: Record<AccountId, string> = {}
    for (const member of (await this.db.group(id))?.members ?? [])
      if (known[member.account]?.name) names[member.account] = known[member.account].name
    await this.#sendNow(id, { t: 'names', names })
  }
  removePerson = async (chatId: ChatId, account: AccountId) =>
    this.#change(await this.#groupOf(chatId), { remove: [account] })
  updateGroup = async (chatId: ChatId, meta: Partial<Pick<GroupMeta, 'name' | 'avatar' | 'admins'>>) =>
    this.#change(await this.#groupOf(chatId), { meta })

  async setTimer(chatId: ChatId, timer: number) {
    const chat = await this.db.chat(chatId)
    if (chat && (await this.#preferredGroup(chat)))
      return this.#change(await this.#groupOf(chatId), { meta: { timer } })
    await this.#step(async (step) => {
      const chat = await this.#chat(step, chatId)
      if (chat) chat.timer = timer
    })
  }

  #accept(step: Step, chat: Chat) {
    chat.state = 'active'
    delete chat.invitedBy
    if (chat.peer)
      step.vault.set(`contact/${chat.peer}`, { ...step.vault.contact(chat.peer), accepted: true })
    for (const id of chat.groups) {
      const entry = step.vault.get(`group/${id}`)
      if (entry) step.vault.set(`group/${id}`, { ...entry, accepted: true })
      step.after.push(() => this.#background(this.#greet(id)))
    }
    step.after.push(() => this.#sendMarksSoon(chat.id))
  }

  acceptRequest(chatId: ChatId) {
    return this.#step(async (step) => {
      const chat = await this.#chat(step, chatId)
      if (chat) this.#accept(step, chat)
    })
  }

  setContact(account: AccountId, change: Partial<Contact>) {
    return this.#step(async (step) =>
      step.vault.set(`contact/${account}`, { ...step.vault.contact(account), ...change }),
    )
  }

  async setChatPrefs(chatId: ChatId, change: Partial<ChatPrefs>) {
    await this.#step(async (step) => {
      step.vault.set(`chat/${chatId}`, { ...step.vault.chatPrefs(chatId), ...change })
      await this.#chat(step, chatId)
    })
    if (change.muted === undefined) return
    for (const group of (await this.db.chat(chatId))?.groups ?? [])
      await this.net.call('group.push', { group, enabled: !change.muted })
  }

  setPreferences(change: Partial<Preferences>) {
    return this.#step(async (step) => step.vault.set('prefs', { ...step.vault.prefs, ...change }))
  }

  async setProfile(profile: Profile) {
    await this.#step(async (step) => {
      step.vault.set('profile', profile)
      step.profiles[this.me] = profile
      step.change.profiles = true
      for (const record of await this.db.groups()) step.batch.group({ ...record, greet: true })
    })
    for (const chat of await this.db.chats())
      if (chat.state === 'active') for (const id of chat.groups) await this.#greet(id)
  }

  /** Deletes a chat on all our devices. `leave` also ends membership; others then remove us from the group. */
  async deleteChat(chatId: ChatId, leave: boolean) {
    const chat = await this.db.chat(chatId)
    if (!chat) return
    if (leave) for (const id of chat.groups) await this.#leave(id)
    await this.#step(async (step) => {
      const messages = await this.db.messages(chatId, Infinity, Infinity)
      // Times given by the server, so another clock cannot make this reach into the future.
      const until = Math.max(0, ...messages.filter((message) => message.seq !== null).map((message) => message.ts))
      step.vault.set(`cleared/${chatId}`, { until, left: leave })
      await this.#clear(step, chatId, Infinity, leave)
    })
  }

  /** Erases what a chat contains up to a point, and the chat itself if no group is behind it. */
  async #clear(step: Step, chatId: ChatId, until: number, leave: boolean) {
    const chat = await this.#chat(step, chatId)
    if (!chat) return
    if (leave)
      for (const id of [...chat.groups]) {
        const record = await this.db.group(id)
        if (record) this.#leaveLocally(step, chat, record)
      }
    const messages = await this.db.messages(chatId, Infinity, Infinity)
    const kept = leave ? [] : messages.filter((message) => message.ts > until)
    for (const message of messages) {
      if (kept.includes(message)) continue
      this.#dropMedia(step, message)
      step.messages.set(message.id, null)
    }
    step.change.messages.push({ chat: chatId, id: '' })
    if (!chat.groups.length && !kept.length) {
      step.chats.delete(chatId)
      step.batch.deleteChat(chatId)
      return
    }
    const last = kept.at(-1)
    chat.last = last ? previewOf(last) : null
    if (!last) chat.unread = 0
    if (!chat.unread) delete chat.mentioned
  }

  async #leave(id: GroupId) {
    const record = await this.db.group(id)
    if (!record) return
    const others = accountsOf(record.members).filter((account) => account !== this.me)
    if (others.length && !record.broken) {
      const { admins, kind } = record.meta
      if (kind === 'group' && admins.length === 1 && admins[0] === this.me)
        await this.#change(id, { meta: { admins: [others[0]] } })
      const own = (await this.db.group(id))!.members.filter((member) => member.account === this.me)
      for (const { index } of own) {
        const body = await this.#step(async (step) => {
          const current = await this.db.group(id)
          if (!current) return null
          const group = await this.#loadGroup(current)
          const proposal = b64(group.propose_removal(this.#identity, index))
          this.#saveGroup(step, current, group)
          return proposal
        })
        if (body) await this.net.call('group.send', { group: id, body, nonce: randomId() })
      }
    }
    await this.net.call('group.leave', { group: id })
    await this.#dropGroup(id)
  }

  // ─── Vault ─────────────────────────────────────────────────────────────────

  #vaultTimer: ReturnType<typeof setTimeout> | undefined
  #pushVaultSoon() {
    clearTimeout(this.#vaultTimer)
    clearTimeout(this.#joinTimer)
    this.#vaultTimer = setTimeout(() => this.#background(this.pushVault()), 1200)
  }

  #vaultKey = () => importKey(vaultKey(this.secrets))

  async pullVault() {
    const { rev, body } = await this.net.call('vault.get', {})
    if (body && rev !== (await this.vault()).data.rev) {
      const remote = await openJson<VaultData['entries']>(await this.#vaultKey(), unb64(body))
      await this.#step(async (step) => {
        const changed = step.vault.merge(remote)
        step.vault.data.rev = rev
        await this.#applyVault(step, changed)
      })
    }
    if ((await this.vault()).data.dirty) await this.pushVault()
    await this.#joinMissing()
  }

  async pushVault() {
    for (let attempt = 0; attempt < 5; attempt++) {
      const { data } = await this.vault()
      if (!data.dirty) return
      const body = b64(await sealJson(await this.#vaultKey(), data.entries))
      try {
        const { rev } = await this.net.call('vault.put', { rev: data.rev, body })
        const sent = JSON.stringify(data.entries)
        await this.#step(async ({ vault, batch }) => {
          const dirty = JSON.stringify(vault.data.entries) !== sent
          // Written directly: this bookkeeping must not trigger another upload.
          Object.assign(vault.data, { rev, dirty })
          batch.value('vault', vault.data)
        })
        return
      } catch (error) {
        if (!(error instanceof ServerError) || error.code !== 'conflict') throw error
        await this.pullVault()
        return
      }
    }
  }

  /** Brings chats in line with what another device of ours decided. */
  async #applyVault(step: Step, changed: string[]) {
    for (const key of changed) {
      const [kind, id] = [key.slice(0, key.indexOf('/')), key.slice(key.indexOf('/') + 1)]
      if (kind === 'read') {
        const chat = await this.#chat(step, id)
        if (!chat) continue
        const read = step.vault.get(`read/${id}`) ?? 0
        const recent = await this.db.messages(id, Infinity, 100)
        chat.unread = recent.filter(
          (message) => message.ts > read && message.sender !== this.me && message.body.t !== 'notice',
        ).length
        if (!chat.unread) delete chat.mentioned
      } else if (kind === 'contact' || kind === 'group') {
        const chat = await this.#chat(step, kind === 'contact' ? `d:${id}` : `g:${id}`)
        const accepted =
          kind === 'contact' ? step.vault.contact(id).accepted : step.vault.get(`group/${id}`)?.accepted
        if (chat?.state === 'request' && accepted) chat.state = 'active'
      } else if (kind === 'cleared') {
        const cleared = step.vault.get(`cleared/${id}`)
        if (cleared) await this.#clear(step, id, cleared.until, cleared.left)
      } else if (key === 'profile') {
        step.profiles[this.me] = step.vault.profile
        step.change.profiles = true
      }
    }
  }

  #joinTimer: ReturnType<typeof setTimeout> | undefined

  /** Joins groups our other devices are in. This is how a linked or recovered device catches up. */
  async #joinMissing() {
    const vault = await this.vault()
    for (const id of vault.keys('group/')) {
      if (await this.db.group(id)) continue
      const entry = vault.get(`group/${id}`)
      if (!entry) continue
      try {
        await this.#rejoin(id, entry.joinKey)
      } catch (error) {
        if (error instanceof Offline) throw error
        console.warn('splince: could not join', error)
        // Usually another member is about to publish usable group info.
        clearTimeout(this.#joinTimer)
        this.#joinTimer = setTimeout(() => this.#background(this.#joinMissing()), 20_000)
      }
    }
  }

  // ─── Devices ───────────────────────────────────────────────────────────────

  /** Signs out another device of ours and removes its key from every group. */
  async removeDevice(device: DeviceId) {
    await this.net.call('devices.remove', { device })
    for (const record of await this.db.groups())
      if (record.members.some((member) => member.device === device))
        await this.#change(record.id, { removeDevice: device })
  }

  /** Leaves everything and deletes the account from the server. Local data is erased by the caller. */
  async destroy() {
    const leaving = (async () => {
      for (const record of await this.db.groups()) await this.#leave(record.id).catch(() => {})
    })()
    await Promise.race([leaving, new Promise((resolve) => setTimeout(resolve, 8000))])
    await this.net.call('account.delete', signDeletion(this.secrets, this.net.host))
  }

  // ─── Ephemeral frames ──────────────────────────────────────────────────────

  async sendEphemeral(group: GroupId, frame: Ephemeral, to?: DeviceId) {
    const record = await this.db.group(group)
    const current = record?.ephemeral[0]
    if (!record || !current) return
    const body = JSON.stringify({ at: Date.now(), to: to ?? null, frame })
    const signature = signWithDevice(this.secrets, ephemeralStatement(group, current.epoch, body))
    const sealed = await seal(
      await importKey(unb64(current.key)),
      padJson({ device: this.secrets.device, signature, body }),
    )
    await this.net.call('group.ephemeral', {
      group, body: b64(concat(epochBytes(current.epoch), sealed)), ...(to ? { to } : {}),
    })
  }

  /** Signatures of recent frames, so that none can be played twice. */
  #heard = new Map<Bytes, number>()

  async #receiveEphemeral(group: GroupId, wire: string) {
    const record = await this.db.group(group)
    const bytes = unb64(wire)
    const epoch = new DataView(bytes.buffer).getUint32(0)
    const key = record?.ephemeral.find((entry) => entry.epoch === epoch)?.key
    if (!record || !key) return
    const envelope = await openJson<{ device: DeviceId; signature: Bytes; body: string }>(
      await importKey(unb64(key)), bytes.subarray(4),
    )
    const member = record.members.find((candidate) => candidate.device === envelope.device)
    if (this.#heard.has(envelope.signature)) return
    const statement = ephemeralStatement(group, epoch, envelope.body)
    if (!member || !verifySignature(member.key, statement, envelope.signature)) return
    const { at, to, frame } = JSON.parse(envelope.body) as { at: number; to: string | null; frame: Ephemeral }
    if (Math.abs(Date.now() - at) > 120_000 || (to && to !== this.secrets.device)) return
    for (const [signature, time] of this.#heard)
      if (Date.now() - time > 300_000) this.#heard.delete(signature)
      else break
    this.#heard.set(envelope.signature, Date.now())
    if (member.account !== this.me && (await this.vault()).contact(member.account).blocked) return
    this.onEphemeral({
      chat: record.chat, group, account: member.account, device: member.device, frame,
    })
  }

  // ─── Calls ─────────────────────────────────────────────────────────────────

  /** The group whose voice room belongs to a chat, created on demand for direct chats. */
  voiceGroup = (chatId: ChatId) => this.#ensureGroup(chatId)

  ring(chatId: ChatId): Promise<string> {
    return this.#step(async (step) => {
      const id = randomId()
      const chat = await this.#chat(step, chatId)
      if (!chat) throw new ActionError('gone')
      const message: Message = {
        id, chat: chatId, group: null, seq: null, ts: Math.max(Date.now(), chat.ts + 1),
        sender: this.me, state: 'pending', body: { t: 'call', seconds: null }, reactions: {},
      }
      this.#putMessage(step, message)
      this.#setLast(chat, message)
      this.#enqueue(step, chatId, { t: 'call', id, state: 'ring' }, 'call')
      return id
    })
  }

  endCall(chatId: ChatId, id: string, seconds: number) {
    return this.#step(async (step) => {
      const message = await this.#message(step, id)
      if (message?.body.t !== 'call') return
      message.body.seconds = Math.max(message.body.seconds ?? 0, seconds)
      this.#putMessage(step, message)
      this.#enqueue(step, chatId, { t: 'call', id, state: 'end', seconds })
    })
  }

  // ─── History transfer ──────────────────────────────────────────────────────

  /** All chats and messages, for a linked device or a backup file. Keys are never included. */
  async #snapshot(): Promise<Buf> {
    const snapshot: Snapshot = {
      v: 1,
      account: this.me,
      chats: await this.db.chats(),
      messages: (await this.db.allMessages()).filter((message) => message.state === 'sent').map(
        // A copy that can be opened later would be a second time.
        (message) => (message.body.t === 'once' ? { ...message, body: { ...message.body, file: null } } : message),
      ),
      profiles: await this.profiles(),
    }
    return compress(utf8(JSON.stringify(snapshot)))
  }

  async #restore(bytes: Uint8Array) {
    const snapshot = JSON.parse(decodeText(await decompress(bytes))) as Snapshot
    if (snapshot.v !== 1 || snapshot.account !== this.me) throw new ActionError('not_allowed')
    await this.#step(async (step) => {
      for (const chat of snapshot.chats) {
        const existing = await this.#chat(step, chat.id)
        if (existing) {
          if (!existing.last || existing.ts < chat.ts) Object.assign(existing, { last: chat.last, ts: chat.ts })
          existing.marks = { ...chat.marks, ...existing.marks }
        } else {
          // Membership is re-established separately; until then a group is only history.
          const state = chat.kind === 'group' ? 'left' : chat.state
          this.#touch(step, { ...chat, groups: [], state })
        }
      }
      for (const message of snapshot.messages)
        if (!(await this.#message(step, message.id))) this.#putMessage(step, message)
      step.profiles = { ...snapshot.profiles, ...step.profiles }
      step.change.profiles = true
    })
  }

  uploadHistory = async (onProgress?: (fraction: number) => void): Promise<Uploaded> =>
    upload(this.net, new Blob([await this.#snapshot()]), onProgress)
  downloadHistory = async (file: Uploaded, onProgress?: (fraction: number) => void) =>
    this.#restore(await download(this.net, file, onProgress))

  /** A backup only this identity's recovery phrase can open. */
  exportBackup = async (): Promise<Buf> =>
    seal(await importKey(backupKey(this.secrets)), await this.#snapshot())
  importBackup = async (bytes: Uint8Array) =>
    this.#restore(await open(await importKey(backupKey(this.secrets)), bytes))

  dispose() {
    clearTimeout(this.#vaultTimer)
    clearTimeout(this.#ackTimer)
    for (const timer of this.#markTimers.values()) clearTimeout(timer)
    this.#forgetLoaded()
  }
}

const epochBytes = (epoch: number) => {
  const bytes = new Uint8Array(4)
  new DataView(bytes.buffer).setUint32(0, epoch)
  return bytes
}

const ephemeralStatement = (group: GroupId, epoch: number, body: string) =>
  `splince-ephemeral-v1\n${group}\n${epoch}\n${body}`

const onceKind = ({ mime }: FileRef) =>
  mime.startsWith('image/') ? 'photo' : mime.startsWith('video/') ? 'video' : 'voice'

const isWritten = ({ body }: Message) => body.t === 'text' || body.t === 'files' || body.t === 'once'

function setMentions(message: Message, mentions?: Mentions) {
  if (mentions) message.mentions = mentions
  else delete message.mentions
}

export function previewOf(message: Message): Preview {
  const { id, sender, body } = message
  switch (body.t) {
    case 'text':
      return { id, sender, kind: 'text', text: body.text.slice(0, 160) }
    case 'files': {
      const [file] = body.files
      const media = /^(image|video|audio)\//.exec(file.mime)?.[1] as 'image' | 'video' | 'audio' | undefined
      const kind = file.wave ? 'voice' : (media ?? 'file')
      return { id, sender, kind, text: body.text.slice(0, 160) || (kind === 'file' ? file.name : '') }
    }
    case 'notice':
      return { id, sender, kind: 'notice', text: '', notice: body.notice }
    default:
      return { id, sender, kind: body.t, text: '' }
  }
}
