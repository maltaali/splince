/**
 * Which group changes are legitimate.
 *
 * MLS guarantees that every member sees the same changes, signed by the member who made them.
 * It does not say who is *allowed* to make them. Every client applies these rules to every commit
 * before accepting it, so neither the server nor an ordinary member can add or remove people.
 * The rules only use data all members share; otherwise members could disagree and split the group.
 */
import type { AccountId, Bytes } from '../../../shared/protocol.ts'
import { text } from './bytes.ts'
import { isSmallImage } from './content.ts'
import { type VerifiedDevice, verifyDevice } from './identity.ts'

export type GroupKind = 'direct' | 'group' | 'self'

/** Group settings, carried in the MLS group context. */
export interface GroupMeta {
  v: 1
  kind: GroupKind
  name: string
  /** Small WebP image as base64url, or empty. */
  avatar: string
  admins: AccountId[]
  /** Seconds until messages disappear, 0 for never. */
  timer: number
  /** Encrypts the group info stored on the server. */
  joinKey: Bytes
}

export interface Member extends VerifiedDevice {
  index: number
}

interface RawDevice {
  credential: Uint8Array
  key: Uint8Array
}

/** The shape returned by `Group.receive` for a commit. */
export interface RawCommit {
  kind: 'commit'
  sender: number | null
  leaf: RawDevice | null
  added: (RawDevice & { by: number })[]
  removed: { by: number | null; index: number }[]
  meta: Uint8Array | null
}

/** What a legitimate commit did, in terms of people. */
export interface CommitSummary {
  by: AccountId
  added: AccountId[]
  /** `by` equals the account itself when someone left. */
  removed: { account: AccountId; by: AccountId }[]
  meta: GroupMeta | null
}

export function parseMeta(bytes: Uint8Array | undefined): GroupMeta {
  const meta = JSON.parse(text(bytes ?? new Uint8Array())) as GroupMeta
  const valid =
    meta.v === 1 &&
    ['direct', 'group', 'self'].includes(meta.kind) &&
    typeof meta.name === 'string' && meta.name.length <= 100 &&
    isSmallImage(meta.avatar, 24_000) &&
    Array.isArray(meta.admins) && meta.admins.every((id) => typeof id === 'string') &&
    Number.isSafeInteger(meta.timer) && meta.timer >= 0 && meta.timer <= 366 * 86_400 &&
    typeof meta.joinKey === 'string' && /^[\w-]{43}$/.test(meta.joinKey)
  if (!valid) throw new Error('invalid group settings')
  return meta
}

export const readMembers = (raw: ({ index: number } & RawDevice)[]): Member[] =>
  raw.map(({ index, credential, key }) => ({ index, ...verifyDevice(credential, key) }))

export const accountsOf = (members: Member[]): AccountId[] => [
  ...new Set(members.map((member) => member.account)),
]

const isAdmin = (meta: GroupMeta, account: AccountId) =>
  meta.kind !== 'group' || meta.admins.includes(account)

/** Verifies a commit against the state before it. Throws if any rule is broken. */
export function judge(commit: RawCommit, members: Member[], meta: GroupMeta): CommitSummary {
  const at = (index: number): Member => {
    const member = members.find((candidate) => candidate.index === index)
    if (!member) throw new Error('unknown member')
    return member
  }
  const refuse = (reason: string): never => {
    throw new Error(`commit refused: ${reason}`)
  }

  if (!commit.leaf) return refuse('no new key for the sender')
  const committer = verifyDevice(commit.leaf.credential, commit.leaf.key)

  if (commit.sender === null) {
    // A device joining by itself: only for accounts that already belong to the group.
    if (!members.some((member) => member.account === committer.account)) refuse('stranger joining')
    if (commit.added.length || commit.meta) refuse('joining device changes the group')
    for (const { index } of commit.removed)
      if (at(index).account !== committer.account) refuse('joining device removes someone else')
    return { by: committer.account, added: [], removed: [], meta: null }
  }

  const sender = at(commit.sender)
  if (committer.key !== sender.key || committer.account !== sender.account) refuse('device key changed')

  const added = new Set<AccountId>()
  for (const raw of commit.added) {
    const device = verifyDevice(raw.credential, raw.key)
    const known = members.some((member) => member.account === device.account)
    const proposer = at(raw.by).account
    if (!known && !isAdmin(meta, proposer)) refuse('only admins add people')
    if (!known && meta.kind !== 'group' && members.length > 1 && accountsOf(members).length > 1)
      refuse('direct chats stay between two people')
    if (known && proposer !== device.account && !isAdmin(meta, proposer)) refuse('foreign device')
    if (!known) added.add(device.account)
  }

  const removedIndexes = new Set(commit.removed.map(({ index }) => index))
  const removed = new Map<AccountId, AccountId>()
  for (const { by, index } of commit.removed) {
    const target = at(index).account
    const proposer = by === null ? refuse('unattributed removal') : at(by).account
    if (proposer !== target && (meta.kind !== 'group' || !meta.admins.includes(proposer)))
      refuse('only admins remove people')
    const gone = members.every((m) => m.account !== target || removedIndexes.has(m.index))
    if (gone) removed.set(target, proposer)
  }

  let next: GroupMeta | null = null
  if (commit.meta) {
    next = parseMeta(commit.meta)
    if (!isAdmin(meta, sender.account)) refuse('only admins change settings')
    if (next.kind !== meta.kind) refuse('the kind of a chat is fixed')
  }

  return {
    by: sender.account,
    added: [...added],
    removed: [...removed].map(([account, by]) => ({ account, by })),
    meta: next,
  }
}
