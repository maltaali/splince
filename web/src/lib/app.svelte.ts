/** The state behind the interface. Components read from here and call its methods. */
import type { AccountId, GroupId, PushSubscriptionData, ServerConfig, ServerPush } from '../../../shared/protocol.ts'
import { unb64 } from '../core/bytes.ts'
import { download, upload } from '../core/files.ts'
import { ActionError, type Change, type EphemeralEvent, RING_TIME } from '../core/engine.ts'
import { createSecrets, identityOf, newPhrase, phraseOf, type Secrets } from '../core/identity.ts'
import type { Alert, Chat, ChatId, FileRef, Mentions, Message, Profile, Theme } from '../core/model.ts'
import { Network, Offline, ServerError, type Status } from '../core/net.ts'
import { accountsOf } from '../core/policy.ts'
import { emptyVault, Vault } from '../core/vault.ts'
import { answerLink, type LinkPackage, LinkRequest } from './link.ts'
import { type Prepared, safeType } from './media.ts'
import type { Candidate } from './mentions.ts'
import { describeAlerts, nameOf, setBadge, showNotice, unreadTotal } from './notify.ts'
import { type Release, releases, releasesSince } from './releases.ts'
import { createSession, eraseDevice, isBundled, openSession, serverOrigin, type Session } from './session.ts'
import { chime, ringtone } from './sounds.ts'
import { detectLanguage, type Language, type StringKey, translate } from './strings.ts'
import { Voice } from './voice.svelte.ts'
import { sweep } from './wave.ts'

/** What can accompany a message besides its text. */
export interface Extra {
  reply?: string
  mentions?: Mentions
  forwarded?: true
  /** Only for a single photo, video or voice message. */
  once?: boolean
}

export type Phase = 'loading' | 'failed' | 'welcome' | 'locked' | 'ready'
export type Panel = 'none' | 'new' | 'settings' | 'details'

/** Settings that belong to this device only and are needed before anything is decrypted. */
interface LocalSettings {
  theme: Theme
  language: Language | null
  sounds: boolean
  /** Minutes in the background after which the app locks. 0 locks at once. */
  lockAfter: number
  phraseSaved: boolean
  contentProtection: boolean
  /** The version whose release notes were last seen. Missing in 1.0.0, which had none. */
  seenVersion?: string
}

const SETTINGS = 'splince-settings'
const PAGE = 50

export class App {
  phase = $state<Phase>('loading')
  status = $state<Status>('connecting')
  config = $state.raw<ServerConfig | null>(null)
  settings = $state<LocalSettings>({
    theme: 'system', language: null, sounds: true, lockAfter: 5, phraseSaved: false,
    contentProtection: false,
    ...JSON.parse(localStorage.getItem(SETTINGS) ?? '{}'),
  })
  dark = $state(false)
  hasLock = $state(false)
  revoked = $state(false)
  updateReady = $state(false)
  /** Release notes to show, after an update or on request. */
  notes = $state.raw<readonly Release[]>([])
  toast = $state<{ text: string; id: number } | null>(null)

  me = $state('')
  chats = $state.raw<Chat[]>([])
  profiles = $state.raw<Record<AccountId, Profile>>({})
  vault = $state.raw(new Vault(emptyVault()))
  panel = $state<Panel>('none')
  open = $state<ChatId | null>(null)
  messages = $state.raw<Message[]>([])
  hasMore = $state(false)
  /** Time up to which the open chat had been read when it was opened. */
  readMark = $state(0)
  typing = $state.raw<ReadonlyMap<ChatId, AccountId[]>>(new Map())
  incoming = $state.raw<{ chat: ChatId; group: GroupId } | null>(null)
  uploads = $state<Record<string, number>>({})
  drafts: Record<ChatId, string> = {}

  session: Session | null = null
  voice = $state.raw<Voice | null>(null)

  #registration: ServiceWorkerRegistration | null = null
  #updateDesktop = false
  #typingTimers = new Map<string, ReturnType<typeof setTimeout>>()
  #typingSent = 0
  #hiddenAt = 0
  #stopRingtone: (() => void) | null = null
  #ringTimer: ReturnType<typeof setTimeout> | undefined
  #destroying = false
  #broadcast = new BroadcastChannel('splince')

  // ─── Texts and names ───────────────────────────────────────────────────────

  get language(): Language {
    return this.settings.language ?? detectLanguage()
  }
  t = (key: StringKey, values?: Record<string, string | number>) => translate(this.language, key, values)

  name = (account: AccountId): string =>
    account === this.me ? this.t('you') : nameOf(account, this.vault, this.profiles)
  avatar = (account: AccountId): string => this.profiles[account]?.avatar ?? ''
  chatName = (chat: Chat): string =>
    chat.kind === 'self' ? this.t('self') : chat.peer ? this.name(chat.peer) : chat.name
  /** How a person is mentioned: by their own name, because a nickname is nobody else's business. */
  mentionable = (chat: Chat): Candidate[] =>
    chat.kind !== 'group' ? [] : chat.accounts.filter((account) => account !== this.me)
      .map((account) => ({ account, label: `@${this.profiles[account]?.name || account.slice(0, 5)}` }))
  chatAvatar = (chat: Chat): string => (chat.peer ? this.avatar(chat.peer) : chat.avatar)

  say(text: string) {
    const id = Date.now()
    this.toast = { text, id }
    setTimeout(() => this.toast?.id === id && (this.toast = null), 3200)
  }

  /** Runs an action and explains a failure instead of leaving the user guessing. */
  async attempt<T>(action: () => Promise<T>): Promise<T | undefined> {
    try {
      return await action()
    } catch (error) {
      console.warn('splince:', error)
      const reason = error instanceof ActionError ? error.reason : null
      const code = error instanceof ServerError ? error.code : null
      this.say(
        this.t(
          reason === 'unreachable' ? 'failedUnreachable'
          : reason === 'not_allowed' ? 'notAllowed'
          : code === 'full' ? 'serverFull'
          : code === 'rate_limited' ? 'limitReached'
          : error instanceof Offline ? 'noServer'
          : 'actionFailed',
        ),
      )
    }
  }

  saveSettings(change: Partial<LocalSettings>) {
    Object.assign(this.settings, change)
    localStorage.setItem(SETTINGS, JSON.stringify(this.settings))
    window.splinceDesktop?.setContentProtection(this.settings.contentProtection)
    document.documentElement.lang = this.language
  }

  // ─── Theme ─────────────────────────────────────────────────────────────────

  #applyTheme() {
    const system = matchMedia('(prefers-color-scheme: dark)').matches
    this.dark = this.settings.theme === 'dark' || (this.settings.theme === 'system' && system)
    document.documentElement.dataset.theme = this.dark ? 'dark' : 'light'
    document.querySelector('meta[name=theme-color]')?.setAttribute('content', this.dark ? '#131412' : '#ECEBE6')
    window.splinceDesktop?.setTheme(this.dark ? 'dark' : 'light')
  }
  setTheme(theme: Theme) {
    this.saveSettings({ theme })
    sweep(() => this.#applyTheme())
  }

  // ─── Start ─────────────────────────────────────────────────────────────────

  async boot() {
    this.#applyTheme()
    document.documentElement.lang = this.language
    matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => this.#applyTheme())
    document.addEventListener('visibilitychange', () => this.#visibility())
    window.addEventListener('focus', () => this.#visibility())
    window.addEventListener('blur', () => this.#visibility())
    for (const event of ['online', 'offline']) window.addEventListener(event, () => this.session?.net.nudge())
    window.addEventListener('hashchange', () => this.#route())
    this.#broadcast.onmessage = ({ data }) =>
      data === 'erased' ? location.replace('/') : this.#changed(data as Change, false)
    this.#prepareUpdates()
    if (window.splinceDesktop)
      window.splinceDesktop.onDeepLink((url) => {
        location.hash = url.replace(/^splince:\/*/, '').replace(/^#?/, '#')
      })
    try {
      await this.#open()
    } catch (error) {
      console.error('splince:', error)
      this.phase = 'failed'
    }
  }

  async #open(passphrase?: string) {
    const opening = await openSession(passphrase)
    if (opening.state === 'none') this.phase = 'welcome'
    else if (opening.state === 'locked') {
      this.hasLock = true
      this.phase = 'locked'
    } else await this.#enter(opening.session)
  }

  /** Returns false if the passphrase is wrong. */
  async unlock(passphrase: string): Promise<boolean> {
    try {
      await this.#open(passphrase)
      return true
    } catch {
      return false
    }
  }

  lock() {
    if (!this.hasLock) return
    void this.voice?.leave()
    this.session?.close()
    // Reloading is the only way to be sure nothing decrypted stays in memory.
    location.replace('/')
  }

  showAllNotes = () => (this.notes = releases)
  closeNotes() {
    this.notes = []
    this.saveSettings({ seenVersion: __VERSION__ })
  }

  async #enter(session: Session, isNew = false) {
    this.session = session
    this.me = session.engine.me
    this.hasLock = !!(await session.vessel.read())?.wrapped
    this.voice = new Voice(session.engine, () => this.vault.prefs.relayCalls && !!this.config?.relay)
    session.engine.onChange = (change) => this.#changed(change, true)
    session.engine.onAlerts = (alerts) => void this.#alert(alerts)
    session.engine.onEphemeral = (event) => this.#ephemeral(event)
    session.net.onStatus = (status) => (this.status = status)
    session.net.onPush = (push) => this.#push(push)
    session.net.onReady = () => {
      this.#reportActive()
      session.engine.online().catch((error) => console.warn('splince:', error))
      this.voice?.reconnected().catch(() => {})
      void session.net.call('config', {}).then((config) => (this.config = config)).catch(() => {})
      void this.#refreshPush().catch(() => {})
    }
    await this.#reload()
    // People who are new have missed nothing.
    if (isNew) this.saveSettings({ seenVersion: __VERSION__ })
    else this.notes = releasesSince(this.settings.seenVersion ?? '1.0.0')
    this.phase = 'ready'
    session.net.connect()
    void navigator.storage?.persist?.()
    setInterval(() => void session.engine.sweep().catch(() => {}), 5000)
    void session.engine.sweep()
    this.#route()
  }

  async #reload() {
    const { db, engine } = this.session!
    ;[this.vault, this.profiles] = [await engine.vault(), await engine.profiles()]
    this.chats = sortChats(await db.chats())
  }

  // ─── Identity ──────────────────────────────────────────────────────────────

  /** Reads the server's settings; throws `Offline` if it cannot be reached. */
  async loadConfig(origin = serverOrigin()): Promise<ServerConfig> {
    this.config = await new Network(origin).call('config', {})
    return this.config
  }

  async #register(phrase: string, invite?: string): Promise<Session> {
    const secrets: Secrets = createSecrets(phrase)
    const net = new Network(serverOrigin())
    await net.call('register', { identity: identityOf(secrets), ...(invite ? { invite } : {}) })
    return createSession(secrets)
  }

  async createIdentity(name: string, invite?: string) {
    const session = await this.#register(newPhrase(), invite)
    await session.engine.setProfile({ name: name.trim(), avatar: '' })
    await this.#enter(session, true)
  }

  async recover(phrase: string) {
    this.saveSettings({ phraseSaved: true })
    await this.#enter(await this.#register(phrase), true)
  }

  async acceptLink(contents: LinkPackage, onProgress: (fraction: number) => void) {
    const session = await this.#register(contents.phrase)
    this.saveSettings({ phraseSaved: true })
    if (contents.history)
      await session.engine.downloadHistory(contents.history, onProgress).catch((error) => console.warn(error))
    await this.#enter(session, true)
  }
  requestLink = () => new LinkRequest()

  async linkDevice(receiver: Uint8Array, onProgress: (fraction: number) => void) {
    const { engine, net } = this.session!
    await engine.pushVault()
    const history = await engine.uploadHistory(onProgress)
    await answerLink(net, receiver, { phrase: phraseOf(engine.secrets), history })
  }

  phrase = () => phraseOf(this.session!.engine.secrets)

  async setLock(passphrase: string | null) {
    await this.session!.setLock(passphrase)
    this.hasLock = passphrase !== null
  }

  /** Erases this device; `identity` also deletes the account from the server. */
  async erase(identity: boolean) {
    await this.voice?.leave()
    if (identity) {
      // The server signs this device out before its answer arrives.
      this.#destroying = true
      try {
        await this.session?.engine.destroy()
      } finally {
        this.#destroying = false
      }
    }
    this.#broadcast.postMessage('erased')
    await eraseDevice(this.session)
    void setBadge(0)
    await sweep(() => {
      this.session = null
      this.phase = 'welcome'
      this.panel = 'none'
      this.open = null
    })
    this.say(this.t('erased'))
    setTimeout(() => location.replace('/'), 1800)
  }

  // ─── Changes ───────────────────────────────────────────────────────────────

  #applying = Promise.resolve()

  /** One after the other: two at once would each start from the same state, and one would be lost. */
  #changed(change: Change, share: boolean) {
    if (share) this.#broadcast.postMessage(change)
    this.#queue(() => this.#apply(change))
  }
  #queue(work: () => Promise<void>) {
    this.#applying = this.#applying.then(work).catch((error) => console.warn('splince:', error))
  }

  /**
   * Reads everything on screen again. The service worker may have stored messages while this page
   * slept, and the server has nothing new to say about those.
   */
  async #refresh() {
    if (!this.session) return
    await this.#reload()
    const { open, session: { db } } = this
    if (!open) return
    if (!this.chats.some((chat) => chat.id === open)) return this.close()
    const limit = Math.max(PAGE, this.messages.length)
    const messages = await db.messages(open, Infinity, limit)
    if (open !== this.open) return
    this.messages = messages
    this.hasMore = messages.length === limit
  }

  async #apply(change: Change) {
    if (!this.session) return
    const { db, engine } = this.session
    if (change.vault) this.vault = await engine.vault()
    if (change.profiles) this.profiles = await engine.profiles()
    if (change.chats?.length) {
      const read = await Promise.all(change.chats.map(async (id) => [id, await db.chat(id)] as const))
      const updated = new Map(this.chats.map((chat) => [chat.id, chat]))
      for (const [id, chat] of read) chat ? updated.set(id, chat) : updated.delete(id)
      this.chats = sortChats([...updated.values()])
      if (this.open && !updated.has(this.open)) this.close()
    }
    const mine = change.messages?.filter((entry) => entry.chat === this.open) ?? []
    // An empty id stands for the whole chat.
    if (mine.some((entry) => !entry.id)) await this.#refresh()
    else if (mine.length) await this.#updateMessages(mine.map((entry) => entry.id))
    if (this.open && document.hasFocus() && change.chats?.includes(this.open)) void engine.markRead(this.open)
    void setBadge(unreadTotal(this.chats, (chat) => this.vault.chatPrefs(chat).muted))
  }

  async #updateMessages(ids: string[]) {
    const chat = this.open
    const read = await Promise.all(ids.map(async (id) => [id, await this.session!.db.message(id)] as const))
    if (chat !== this.open) return
    const fresh = new Map(this.messages.map((message) => [message.id, message]))
    for (const [id, message] of read) message ? fresh.set(id, message) : fresh.delete(id)
    this.messages = [...fresh.values()].sort((a, b) => a.ts - b.ts)
  }

  #push(push: ServerPush) {
    if (push.ev === 'voice') {
      this.voice?.roomChanged(push.group, push.devices)
      if (this.incoming?.group === push.group && !push.devices.length) this.#stopIncoming()
    } else if (push.ev === 'revoked') {
      if (this.#destroying) return
      this.revoked = true
      this.session?.net.disconnect()
    } else this.session?.engine.handlePush(push)
  }

  #ephemeral(event: EphemeralEvent) {
    const { chat, account, frame } = event
    if (frame.t !== 'typing') return void this.voice?.receive(event).catch(() => {})
    if (account === this.me) return
    const key = `${chat}/${account}`
    clearTimeout(this.#typingTimers.get(key))
    const set = (on: boolean) => {
      const rest = (this.typing.get(chat) ?? []).filter((other) => other !== account)
      this.typing = new Map(this.typing).set(chat, on ? [...rest, account] : rest)
    }
    set(frame.on)
    if (frame.on) this.#typingTimers.set(key, setTimeout(() => set(false), 6000))
  }

  async #alert(alerts: Alert[]) {
    const call = alerts.find((alert) => alert.kind === 'call')
    if (call) await this.#ring(call)
    const looking = document.visibilityState === 'visible' && document.hasFocus()
    const others = alerts.filter((alert) => !looking || (alert.chat !== this.open && alert.kind !== 'call'))
    if (!others.length) return
    if (this.settings.sounds && !call) chime('message')
    if (looking || !this.session) return
    for (const notice of await describeAlerts(this.session.engine, others, this.language)) {
      if (window.splinceDesktop) {
        const shown = new Notification(notice.title, { body: notice.body, tag: notice.chat, silent: true })
        shown.onclick = () => {
          window.splinceDesktop!.focus()
          void this.show(notice.chat)
        }
      } else if (this.#registration && Notification.permission === 'granted')
        await showNotice(this.#registration, notice).catch(() => {})
    }
  }

  // ─── Chats ─────────────────────────────────────────────────────────────────

  get current(): Chat | undefined {
    return this.chats.find((chat) => chat.id === this.open)
  }

  async show(id: ChatId) {
    if (!this.session) return
    if (!(await this.session.db.chat(id))) return
    this.panel = this.panel === 'new' || this.panel === 'settings' ? 'none' : this.panel
    if (this.open === id) return
    this.readMark = this.vault.get(`read/${id}`) ?? 0
    const messages = await this.session.db.messages(id, Infinity, PAGE)
    this.messages = messages
    this.hasMore = messages.length === PAGE
    this.open = id
    history.replaceState(null, '', `#chat/${id}`)
    if (document.hasFocus() || document.visibilityState === 'visible') void this.session.engine.markRead(id)
  }

  close() {
    this.open = null
    this.messages = []
    if (this.panel === 'details') this.panel = 'none'
    history.replaceState(null, '', location.pathname)
  }

  async loadEarlier() {
    const first = this.messages[0]
    if (!this.open || !first || !this.hasMore) return
    const chat = this.open
    const earlier = await this.session!.db.messages(chat, first.ts, PAGE)
    if (chat !== this.open) return
    this.hasMore = earlier.length === PAGE
    const known = new Set(this.messages.map((message) => message.id))
    this.messages = [...earlier.filter((message) => !known.has(message.id)), ...this.messages]
  }

  /** Links look like `#add/<id>` and `#chat/<id>`. The part after # never reaches a server. */
  #route() {
    const [kind, value = ''] = location.hash.slice(1).split(/\/(.*)/)
    if (this.phase !== 'ready') return
    if (kind === 'chat') void this.show(decodeURIComponent(value))
    else if (kind === 'add') this.panel = 'new'
  }

  async startChat(account: AccountId) {
    const id = await this.attempt(() => this.session!.engine.startDirect(account))
    if (id) await this.show(id)
  }

  shareLink = (): string => `${serverOrigin()}/#add/${this.me}`

  /** Everyone we have talked to, for pickers. */
  get people(): AccountId[] {
    const seen = new Set(
      this.chats.filter((chat) => chat.state === 'active').flatMap((chat) => chat.accounts),
    )
    return [...seen]
      .filter((account) => account !== this.me && !this.vault.contact(account).blocked)
      .sort((a, b) => this.name(a).localeCompare(this.name(b), this.language))
  }

  async search(query: string): Promise<Message[]> {
    const needle = query.toLocaleLowerCase(this.language)
    const all = await this.session!.db.allMessages()
    return all
      .filter((message) => 'text' in message.body && message.body.text.toLocaleLowerCase(this.language).includes(needle))
      .sort((a, b) => b.ts - a.ts)
      .slice(0, 50)
  }

  async sendTyping(on: boolean) {
    const chat = this.current
    const [group] = chat?.groups ?? []
    if (!group || chat?.state !== 'active' || chat.kind === 'self' || !this.vault.prefs.typing) return
    if (on && Date.now() - this.#typingSent < 3000) return
    if (!on && !this.#typingSent) return
    this.#typingSent = on ? Date.now() : 0
    await this.session!.engine.sendEphemeral(group, { t: 'typing', on }).catch(() => {})
  }

  /** Deletes a chat and moves on from it: what is left of an open one would look as if nothing happened. */
  async deleteChat({ id }: Chat, leave: boolean) {
    await this.attempt(async () => {
      await this.session!.engine.deleteChat(id, leave)
      if (this.open === id) this.close()
    })
  }

  /** Passes a message on. Files are uploaded anew, so the server cannot tell that they are the same. */
  async forward({ id }: Message, chats: ChatId[]) {
    await this.attempt(async () => {
      const { db, engine } = this.session!
      const body = (await db.message(id))?.body
      if (body?.t === 'text') for (const chat of chats) await engine.send(chat, { text: body.text, forwarded: true })
      if (body?.t !== 'files') return
      const files: Prepared[] = []
      for (const file of body.files) {
        const { name, mime, width, height, duration, preview, wave } = file
        const blob = new Blob([await this.fileBytes(file)], { type: safeType(mime) })
        files.push({ blob, info: { name, mime, width, height, duration, preview, wave } })
      }
      for (const chat of chats) await this.sendFiles(chat, files, body.text, { forwarded: true })
    })
  }

  /** Fetches a view-once file and gives it up on this device before it is shown. */
  async openOnce({ id, body }: Message, onProgress: (fraction: number) => void): Promise<string | undefined> {
    if (body.t !== 'once' || !body.file) return
    const { file } = body
    const { net, engine } = this.session!
    let bytes
    try {
      bytes = await download(net, file, onProgress)
    } catch (error) {
      return void this.say(this.t(error instanceof Offline ? 'noServer' : 'fileGone'))
    }
    if (await this.attempt(() => engine.markOpened(id))) return URL.createObjectURL(new Blob([bytes], { type: safeType(file.mime) }))
  }

  /** While a view-once file is on screen: keeps it out of captures where the system allows that. */
  guard(url: string): () => void {
    window.splinceDesktop?.setContentProtection(true)
    return () => {
      URL.revokeObjectURL(url)
      window.splinceDesktop?.setContentProtection(this.settings.contentProtection)
    }
  }

  async sendFiles(chat: ChatId, files: Prepared[], text: string, extra: Extra = {}) {
    const limit = this.config?.maxFileBytes ?? Infinity
    if (files.some((file) => file.blob.size > limit))
      return this.say(this.t('fileTooBig', { size: formatSize(limit, this.language) }))
    const key = `${chat}/${Date.now()}`
    this.uploads[key] = 0
    const { once, ...rest } = extra
    await this.attempt(async () => {
      const { net, db, engine } = this.session!
      const done: FileRef[] = []
      for (const [index, { blob, info }] of files.entries()) {
        const uploaded = await upload(net, blob, (part) => (this.uploads[key] = (index + part) / files.length))
        if (!once) await db.keepMedia(uploaded.blob, new Uint8Array(await blob.arrayBuffer())).catch(() => {})
        done.push({ ...info, ...uploaded })
      }
      if (!once) return void (await engine.send(chat, { text, files: done, ...rest }))
      const { preview: _, ...file } = done[0]!
      await engine.send(chat, { text: '', once: file })
      if (text) await engine.send(chat, { text, ...rest })
    })
    delete this.uploads[key]
  }

  #urls = new Map<string, Promise<string>>()

  /** Object URL of a decrypted file; downloads it if it is not on this device yet. */
  fileUrl(file: FileRef, onProgress?: (fraction: number) => void): Promise<string> {
    const cached = this.#urls.get(file.blob)
    if (cached) return cached
    const url = this.fileBytes(file, onProgress).then((bytes) =>
      URL.createObjectURL(new Blob([bytes], { type: safeType(file.mime) })),
    )
    url.catch(() => this.#urls.delete(file.blob))
    this.#urls.set(file.blob, url)
    return url
  }
  async fileBytes(file: FileRef, onProgress?: (fraction: number) => void) {
    const { db, net } = this.session!
    const local = await db.media(file.blob)
    if (local) return local
    const bytes = await download(net, file, onProgress)
    await db.keepMedia(file.blob, bytes).catch(() => {})
    return bytes
  }

  /** How far a message of ours has come. */
  progress(message: Message, chat: Chat): 'pending' | 'failed' | 'sent' | 'delivered' | 'read' {
    if (message.state !== 'sent') return message.state
    const others = chat.accounts.filter((account) => account !== this.me)
    const marks = chat.marks[message.group ?? ''] ?? {}
    const reached = (mark: 'd' | 'r') =>
      others.length > 0 && others.every((account) => (marks[account]?.[mark] ?? 0) >= (message.seq ?? Infinity))
    if (reached('r') && this.vault.prefs.readReceipts) return 'read'
    return reached('d') ? 'delivered' : 'sent'
  }

  // ─── Voice ─────────────────────────────────────────────────────────────────

  async joinVoice(chat: ChatId, ring = false) {
    this.#stopIncoming()
    const error = await this.voice!.join(chat, ring)
    if (error) this.say(this.t(error === 'microphone' ? 'micDenied' : error === 'full' ? 'roomFull' : 'callFailed'))
  }

  /** People in a chat's voice room right now. */
  inVoice(chat: Chat): AccountId[] {
    const devices = chat.groups.flatMap((group) => this.voice?.rooms.get(group) ?? [])
    if (!devices.length) return []
    const known = new Map(this.#members.get(chat.id)?.map((member) => [member.device, member.account]))
    return [...new Set(devices.map((device) => known.get(device) ?? device))]
  }
  #members = $state.raw<ReadonlyMap<ChatId, { device: string; account: AccountId }[]>>(new Map())
  async loadMembers(chat: Chat) {
    const records = await Promise.all(chat.groups.map((group) => this.session!.db.group(group)))
    const members = records.flatMap((record) => record?.members ?? [])
    this.#members = new Map(this.#members).set(chat.id, members)
    return accountsOf(members)
  }

  async #ring({ chat, message }: Alert) {
    const ringing = await this.session!.db.message(message)
    if (!ringing?.group || this.voice?.chat) return
    this.incoming = { chat, group: ringing.group }
    if (this.settings.sounds) this.#stopRingtone = ringtone()
    clearTimeout(this.#ringTimer)
    this.#ringTimer = setTimeout(() => this.#stopIncoming(), RING_TIME)
  }
  #stopIncoming() {
    this.incoming = null
    clearTimeout(this.#ringTimer)
    this.#stopRingtone?.()
    this.#stopRingtone = null
  }
  async answer() {
    const call = this.incoming
    if (!call) return
    await this.show(call.chat)
    await this.joinVoice(call.chat)
  }
  async declineCall() {
    const call = this.incoming
    this.#stopIncoming()
    if (call) await this.voice!.decline(call.group)
  }

  // ─── Presence, push, updates ───────────────────────────────────────────────

  #visibility() {
    const active = document.visibilityState === 'visible' && document.hasFocus()
    if (active) {
      this.session?.net.nudge()
      if (this.phase === 'ready') this.#queue(() => this.#refresh())
      if (this.open) void this.session?.engine.markRead(this.open)
      if (this.hasLock && this.phase === 'ready' && this.#hiddenAt && !this.voice?.chat
        && Date.now() - this.#hiddenAt > this.settings.lockAfter * 60_000) return this.lock()
      this.#hiddenAt = 0
    } else this.#hiddenAt ||= Date.now()
    this.#reportActive()
  }
  #reportActive() {
    if (this.status !== 'online' || !this.session) return
    const active = document.visibilityState === 'visible' && document.hasFocus()
    this.session.net.call('active', { active }).catch(() => {})
  }

  get pushState(): 'on' | 'off' | 'blocked' | 'install' | 'unsupported' {
    if (window.splinceDesktop) return 'unsupported'
    const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
    if (ios && !matchMedia('(display-mode: standalone)').matches) return 'install'
    if (!('PushManager' in window) || !('serviceWorker' in navigator)) return 'unsupported'
    if (Notification.permission === 'denied') return 'blocked'
    return this.pushEnabled ? 'on' : 'off'
  }
  pushEnabled = $state(false)

  async #refreshPush() {
    const subscription = await this.#registration?.pushManager?.getSubscription()
    this.pushEnabled = !!subscription
    if (subscription) await this.#storePush(subscription)
  }
  #storePush = (subscription: PushSubscription) =>
    this.session!.net.call('push.set', { subscription: subscription.toJSON() as PushSubscriptionData })

  /** Has to be called from a click: browsers only ask for permission then. */
  async setPush(enabled: boolean) {
    if (!enabled) {
      await (await this.#registration?.pushManager.getSubscription())?.unsubscribe()
      await this.session!.net.call('push.set', { subscription: null })
      this.pushEnabled = false
      return
    }
    if ((await Notification.requestPermission()) !== 'granted') return this.say(this.t('pushBlocked'))
    const config = this.config ?? (await this.loadConfig())
    const registration = await navigator.serviceWorker.ready
    this.#registration = registration
    const subscription = await registration.pushManager.subscribe({
      userVisibleOnly: true, applicationServerKey: unb64(config.pushKey),
    })
    await this.#storePush(subscription)
    this.pushEnabled = true
  }

  #prepareUpdates() {
    window.splinceDesktop?.onUpdateReady(() => {
      this.#updateDesktop = true
      this.updateReady = true
    })
    if (isBundled || import.meta.env.DEV || !('serviceWorker' in navigator)) return
    const hadWorker = !!navigator.serviceWorker.controller
    let reloading = false
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (hadWorker && !reloading) location.reload()
      reloading = true
    })
    navigator.serviceWorker.addEventListener('message', ({ data }) => data?.open && void this.show(data.open))
    void navigator.serviceWorker.register('/sw.js', { type: 'module' }).then((registration) => {
      this.#registration = registration
      const watch = () => {
        // Applied silently at startup, offered with a button while the app is in use.
        if (registration.waiting && hadWorker) this.updateReady = true
      }
      watch()
      registration.addEventListener('updatefound', () =>
        registration.installing?.addEventListener('statechange', watch),
      )
      setInterval(() => void registration.update().catch(() => {}), 3_600_000)
      if (this.status === 'online') void this.#refreshPush()
    }).catch((error) => console.warn('splince: service worker', error))
  }
  update() {
    if (this.#updateDesktop) window.splinceDesktop!.installUpdate()
    else this.#registration?.waiting?.postMessage('activate')
  }

  /** Why creating an identity failed, in words. */
  explain(error: unknown): string {
    if (error instanceof ServerError) {
      if (error.code === 'invite_required') return this.t('inviteNeeded')
      if (error.code === 'registration_closed') return this.t('registrationClosed')
      if (error.code === 'rate_limited') return this.t('tooMany')
      if (error.code === 'full') return this.t('serverFull')
    }
    return this.t(error instanceof Offline ? 'noServer' : 'actionFailed')
  }
}

const sortChats = (chats: Chat[]) => chats.sort((a, b) => b.ts - a.ts)

export function formatSize(bytes: number, language: Language): string {
  const units = ['byte', 'kilobyte', 'megabyte', 'gigabyte']
  const power = Math.min(3, Math.floor(Math.log2(Math.max(bytes, 1)) / 10))
  return new Intl.NumberFormat(language, {
    style: 'unit', unit: units[power], unitDisplay: 'short', maximumFractionDigits: power > 1 ? 1 : 0,
  }).format(bytes / 1024 ** power)
}

export const app = new App()
export const t = app.t
