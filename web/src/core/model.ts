/** Shapes of everything stored on this device and everything sent inside encrypted messages. */
import type { AccountId, Bytes, DeviceId, GroupId } from '../../../shared/protocol.ts'
import type { GroupMeta, Member } from './policy.ts'

// ─── Message content (inside MLS, never visible to the server) ───────────────

/** Everything needed to download and decrypt an uploaded file. */
export interface FileRef {
  blob: string
  key: Bytes
  parts: number
  size: number
  name: string
  mime: string
  /** When the server deletes its copy, in milliseconds. */
  expires: number
  width?: number
  height?: number
  /** Seconds, for audio and video. */
  duration?: number
  /** Tiny WebP preview as base64url. */
  preview?: Bytes
  /** Loudness curve of a voice message, 0–31 per bar. */
  wave?: number[]
}

export interface Profile {
  name: string
  /** Small WebP image as base64url, or empty. */
  avatar: string
  /** A few words about themselves, shown under the name. */
  bio?: string
}

/** Who a text mentions, and the words that do it. Those are the person's own name, never a nickname. */
export type Mentions = Record<AccountId, string>

interface Written {
  id: string
  text: string
  reply?: string
  ttl?: number
  /** Passed on from another chat. Says nothing about where it came from. */
  forwarded?: true
  mentions?: Mentions
}
export interface TextContent extends Written {
  t: 'text'
}
export interface FileContent extends Written {
  t: 'files'
  files: FileRef[]
}
/**
 * A photo, video or voice message to be opened a single time. A kind of its own rather than a flag: versions that
 * do not know it must refuse it instead of keeping it like any other picture.
 */
export interface OnceContent {
  t: 'once'
  id: string
  file: FileRef
  ttl?: number
}
export type VisibleContent = TextContent | FileContent | OnceContent

export type Content =
  | VisibleContent
  | { t: 'edit'; id: string; text: string; mentions?: Mentions }
  /** Tells the sender, and our own other devices, that a view-once file was opened. */
  | { t: 'opened'; id: string }
  | { t: 'delete'; id: string }
  | { t: 'react'; id: string; emoji: string }
  /** Watermarks: everything up to these log positions was delivered / read. */
  | { t: 'marks'; delivered: number; read: number }
  | ({ t: 'profile' } & Profile)
  /** Names an inviter knows, so newcomers don't start with bare ids. */
  | { t: 'names'; names: Record<AccountId, string> }
  | { t: 'call'; id: string; state: 'ring' }
  | { t: 'call'; id: string; state: 'end'; seconds: number }

/** Short-lived frames that bypass the log: typing, call signalling. */
export type Ephemeral =
  | { t: 'typing'; on: boolean }
  | { t: 'voice'; muted: boolean }
  | { t: 'decline' }
  | { t: 'offer' | 'answer'; session: string; sdp: string }
  | { t: 'ice'; session: string; candidate: RTCIceCandidateInit }

// ─── Local records ───────────────────────────────────────────────────────────

/** `d:<account>` for direct chats, `g:<group>` for groups, `self` for the note-to-self chat. */
export type ChatId = string

export interface GroupRecord {
  id: GroupId
  chat: ChatId
  /** Changes on every write; tells other tabs and the service worker their copy is stale. */
  version: string
  /** Last processed log position. */
  seq: number
  /** Log position of the last commit, needed to submit the next one. */
  lastCommit: number
  epoch: number
  meta: GroupMeta
  members: Member[]
  /** Keys for ephemeral frames, current epoch first. */
  ephemeral: { epoch: number; key: Bytes }[]
  /** A commit handed to the server whose place in the log is not known yet. */
  pending: PendingCommit | null
  /** Whether our profile still has to be announced here. */
  greet: boolean
  /**
   * The device should rejoin: events were lost for certain, or several in a row could not be
   * decrypted. In the second case the chat continues until rejoining has worked.
   */
  broken: false | 'suspect' | 'lost'
  marks: { delivered: number; read: number }
  /** When this device last replaced its own keys, see `Engine.refreshKeys`. */
  refreshed: number
}

export interface PendingCommit {
  after: number
  body: Bytes
  info: Bytes
  add: { device: DeviceId; welcome: Bytes }[]
  remove: DeviceId[]
}

export type ChatState = 'active' | 'request' | 'left'

export interface Chat {
  id: ChatId
  kind: 'direct' | 'group' | 'self'
  state: ChatState
  /** Groups backing this chat. Only a direct chat can have several, see `preferredGroup`. */
  groups: GroupId[]
  /** The group the other person last wrote to in a direct chat, so one they do receive. */
  heard?: GroupId
  /** The other person in a direct chat. */
  peer?: AccountId
  /** Who added us, while `state` is `request`. */
  invitedBy?: AccountId
  /** Mirrors of the group settings and members, for lists. */
  name: string
  avatar: string
  timer: number
  admins: AccountId[]
  accounts: AccountId[]
  last: Preview | null
  /** Sort key: time of the last visible activity. */
  ts: number
  unread: number
  /** Something unread mentions or answers us. */
  mentioned?: boolean
  /** Per account: highest delivered / read position for each backing group. */
  marks: Record<GroupId, Record<AccountId, { d: number; r: number }>>
}

export interface Preview {
  id: string
  sender: AccountId
  text: string
  kind: 'text' | 'image' | 'video' | 'audio' | 'voice' | 'file' | 'deleted' | 'notice' | 'call' | 'once'
  notice?: Notice
}

export type Notice =
  | { n: 'created'; by: AccountId }
  | { n: 'added'; by: AccountId; who: AccountId[] }
  | { n: 'removed'; by: AccountId; who: AccountId }
  | { n: 'left'; who: AccountId }
  | { n: 'renamed'; by: AccountId; name: string }
  | { n: 'avatar'; by: AccountId }
  | { n: 'timer'; by: AccountId; seconds: number }
  | { n: 'admins'; by: AccountId }
  /** Messages were missed because this device was away longer than the server keeps them. */
  | { n: 'gap' }
  | { n: 'undecryptable' }

export type MessageState = 'pending' | 'sent' | 'failed'

export interface Message {
  id: string
  chat: ChatId
  /** Log position; null until the server accepted it. */
  group: GroupId | null
  seq: number | null
  ts: number
  sender: AccountId
  state: MessageState
  body:
    | { t: 'text'; text: string }
    | { t: 'files'; files: FileRef[]; text: string }
    /** `file` is gone once it was opened, and on the sender's side once it was sent. */
    | { t: 'once'; file: FileRef | null; kind: 'photo' | 'video' | 'voice'; opened: AccountId[] }
    | { t: 'deleted' }
    | { t: 'notice'; notice: Notice }
    /** `seconds` is null while ringing, 0 if the call was never answered. */
    | { t: 'call'; seconds: number | null }
  reply?: string
  forwarded?: true
  mentions?: Mentions
  edited?: boolean
  reactions: Record<string, AccountId[]>
  /** Time at which the message is erased. */
  expires?: number
}

export interface OutboxItem {
  id?: number
  chat: ChatId
  content: Content
  nonce: string
  notify?: 'message' | 'call'
  /** Set once encrypted. A retry must resend these exact bytes. */
  sealed?: { group: GroupId; body: Bytes }
}

// ─── Synchronised account state (the vault) ──────────────────────────────────

export interface Contact {
  /** Name chosen by the user, overriding the person's own. */
  name: string
  accepted: boolean
  blocked: boolean
}

export interface ChatPrefs {
  muted: boolean
  pinned: boolean
  archived: boolean
  /** In a group that is not muted: tell only about messages that mention or answer us. */
  mentionsOnly: boolean
}

export type Theme = 'system' | 'light' | 'dark'

export interface Preferences {
  readReceipts: boolean
  typing: boolean
  /** Route calls through the relay so the other side never sees this device's address. */
  relayCalls: boolean
  /** What notifications show. */
  previews: 'full' | 'name' | 'none'
  /** Default disappearing-message timer for new chats, in seconds. */
  timer: number
  /** Whose first message or invitation gets through. Everyone else is turned away without a word. */
  reach: 'everyone' | 'groups' | 'contacts'
}

export const defaultPreferences: Preferences = {
  readReceipts: true,
  typing: true,
  relayCalls: false,
  previews: 'name',
  timer: 0,
  reach: 'everyone',
}
export const defaultContact: Contact = { name: '', accepted: false, blocked: false }
export const defaultChatPrefs: ChatPrefs = { muted: false, pinned: false, archived: false, mentionsOnly: false }

/** Something the user should be told about if they are not looking. */
export interface Alert {
  chat: ChatId
  message: string
  kind: 'message' | 'request' | 'call'
}
