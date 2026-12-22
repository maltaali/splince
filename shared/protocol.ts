/**
 * The complete client/server contract.
 *
 * The server is a blind relay: every `Bytes` value marked "opaque" is ciphertext
 * it cannot read. Both sides import this file, so a wire change is one edit.
 *
 * Transport: the same operations are available over
 *   - WebSocket `/api/ws`   request `{ id, op, ...params }`, reply `{ re: id, ok, result | error }`
 *   - HTTP POST `/api/rpc`  request `{ op, ...params }` + `Authorization: Bearer <token>`,
 *                           reply `{ ok, result | error }` (used by the service worker)
 * On a WebSocket the first authenticated call is `auth`; HTTP sends the token in the header.
 * File parts travel over `PUT|GET /api/blobs/:id/:part` as raw bytes with the same header.
 */

/** Base64url without padding. */
export type Bytes = string
/** 25 Crockford base32 characters, derived from the account public key. */
export type AccountId = string
/** 25 Crockford base32 characters, derived from the device public key. */
export type DeviceId = string
/** 128 random bits as base64url. */
export type GroupId = string

export const PROTOCOL_VERSION = 1

export const LIMITS = {
  /** Largest `body` of an event, in decoded bytes. */
  eventBytes: 256 * 1024,
  /** Largest encrypted group info or vault, in decoded bytes. */
  stateBytes: 2 * 1024 * 1024,
  ephemeralBytes: 64 * 1024,
  keyPackageBytes: 8 * 1024,
  keyPackagesPerDevice: 100,
  devicesPerAccount: 10,
  groupDevices: 1000,
  voiceParticipants: 10,
  /** Plaintext bytes per file part. Small enough for Cloudflare's 100 MB request limit. */
  partBytes: 4 * 1024 * 1024,
  syncEvents: 200,
} as const

/**
 * Domain-separated strings that are signed with Ed25519.
 * The device certificate binds a device key to an account key; the token proves
 * possession of the device key and is only valid for one host and a short time.
 */
export const signedStrings = {
  deviceCertificate: (devicePublicKey: Bytes) => `splince-device-v1\n${devicePublicKey}`,
  token: (host: string, device: DeviceId, expires: number) =>
    `splince-auth-v1\n${host}\n${device}\n${expires}`,
  accountDeletion: (host: string, account: AccountId, expires: number) =>
    `splince-delete-v1\n${host}\n${account}\n${expires}`,
}

/** Input to SHA-256 when deriving identifiers. The first 125 bits become the id. */
export const idPrefix = { account: 'splince-account-v1', device: 'splince-device-id-v1' }

/** Longest validity a server accepts for a token, in seconds. */
export const TOKEN_LIFETIME = 3600

// ─── Entities ────────────────────────────────────────────────────────────────

/** Public facts that let anyone verify a device without trusting the server. */
export interface DeviceIdentity {
  accountKey: Bytes
  deviceKey: Bytes
  /** Signature by `accountKey` over `signedStrings.deviceCertificate(deviceKey)`. */
  certificate: Bytes
}

export type EventKind = 'message' | 'commit'

/** One entry of a group's ordered log. Every member device reads the same log. */
export interface GroupEvent {
  group: GroupId
  /** 1, 2, 3 … without gaps within a group. */
  seq: number
  kind: EventKind
  /** Opaque MLS message. */
  body: Bytes
  /** Server receive time in milliseconds. */
  ts: number
}

/** Delivered to a single device, outside any group log. */
export interface InboxItem {
  id: number
  kind: 'welcome'
  group: GroupId
  /** The group log position this welcome corresponds to. Reading continues at `seq + 1`. */
  seq: number
  /** Opaque MLS welcome. */
  body: Bytes
  ts: number
}

export interface ServerConfig {
  protocol: number
  version: string
  name: string
  registration: 'open' | 'invite' | 'closed'
  /** VAPID public key, base64url. */
  pushKey: string
  maxFileBytes: number
  /** Days an undelivered event or an uploaded file is kept. */
  retentionDays: number
  /** Whether a TURN relay is configured, i.e. whether "hide my IP address in calls" can work. */
  relay: boolean
}

export interface IceServer {
  urls: string[]
  username?: string
  credential?: string
}

export interface PushSubscriptionData {
  endpoint: string
  keys: { p256dh: string; auth: string }
}

// ─── Operations ──────────────────────────────────────────────────────────────

/** Operations that need no authentication. */
export interface PublicOps {
  config: { params: {}; result: ServerConfig }
  /** Creates the account on first use, or adds a device to an existing account. Idempotent. */
  register: {
    params: { identity: DeviceIdentity; invite?: string }
    result: { account: AccountId; device: DeviceId; created: boolean }
  }
  /** Collects a device-link package. Each mailbox can be read once. */
  'link.take': { params: { mailbox: string }; result: { body: Bytes | null } }
}

export interface PrivateOps {
  auth: { params: { token: string }; result: { account: AccountId; device: DeviceId } }

  /** Whether the user is looking at this device. Devices that are not active get push messages. */
  active: { params: { active: boolean }; result: {} }

  /**
   * Returns events after this device's cursors, oldest first within each group,
   * plus inbox items. Call again while `more` is true, acknowledging in between.
   * `known` gives the last position seen per group.
   * `truncated` lists groups whose log no longer reaches back to the cursor, or ends before the
   * known position because the server was restored from a backup:
   * the device has to rejoin them with `group.join`.
   * `removed` lists groups in `known` that this device no longer belongs to.
   */
  sync: {
    params: { known?: Record<GroupId, number> }
    result: {
      events: GroupEvent[]
      inbox: InboxItem[]
      truncated: GroupId[]
      removed: GroupId[]
      vaultRev: number
      keyPackages: number
      more: boolean
    }
  }
  /** Moves cursors forward and drops inbox items. */
  ack: { params: { cursors?: Record<GroupId, number>; inbox?: number[] }; result: {} }

  /** Adds one-time packages; `lastResort` replaces the reusable fallback. */
  'keys.upload': { params: { packages: Bytes[]; lastResort?: Bytes }; result: { count: number } }
  /** Consumes one package per device of an account. `exclude` skips devices already present. */
  'keys.claim': {
    params: { account: AccountId; exclude?: DeviceId[] }
    result: { devices: { device: DeviceId; keyPackage: Bytes }[] }
  }

  /** Registers a new group with the caller as only member. `info` is opaque. */
  'group.create': { params: { group: GroupId; info: Bytes }; result: {} }
  /**
   * Appends a commit. Accepted only if `after` equals the seq of the latest commit
   * (0 if none), which gives every member the same commit order. Otherwise fails with `conflict`.
   */
  'group.commit': {
    params: {
      group: GroupId
      after: number
      body: Bytes
      info: Bytes
      add?: { device: DeviceId; welcome: Bytes }[]
      remove?: DeviceId[]
    }
    result: { seq: number }
  }
  /**
   * Appends a message. `nonce` makes retries idempotent: the original seq is returned.
   * `notify` lets the server wake inactive devices; it is the only hint about the content.
   */
  'group.send': {
    params: { group: GroupId; body: Bytes; nonce: string; notify?: 'message' | 'call' }
    result: { seq: number; ts: number }
  }
  /** Encrypted group info for joining by external commit. Requires an account that is a member. */
  'group.info': { params: { group: GroupId }; result: { info: Bytes; lastCommit: number } }
  /** Joins with an external commit. Same ordering rule as `group.commit`. */
  'group.join': {
    params: { group: GroupId; after: number; body: Bytes; info: Bytes }
    result: { seq: number }
  }
  /** Removes all devices of the calling account from delivery, or with `device` only the calling one. */
  'group.leave': { params: { group: GroupId; device?: boolean }; result: {} }
  /** Notification switch per group for this device. */
  'group.push': { params: { group: GroupId; enabled: boolean }; result: {} }
  /** Relays an opaque frame to connected member devices. Never stored. */
  'group.ephemeral': { params: { group: GroupId; body: Bytes; to?: DeviceId }; result: {} }

  /** Joins the group's voice room; returns who is already there. */
  'voice.join': { params: { group: GroupId }; result: { devices: DeviceId[]; ice: IceServer[] } }
  'voice.leave': { params: { group: GroupId }; result: {} }

  /** Encrypted account state (contacts, groups, preferences), synchronised between own devices. */
  'vault.get': { params: {}; result: { rev: number; body: Bytes | null } }
  /** Compare-and-swap: fails with `conflict` unless `rev` is the current revision. */
  'vault.put': { params: { rev: number; body: Bytes }; result: { rev: number } }

  'devices.list': {
    params: {}
    result: { devices: { device: DeviceId; identity: DeviceIdentity; createdDay: string; seenDay: string }[] }
  }
  /** Signs a device out for good. Its key can never register again. */
  'devices.remove': { params: { device: DeviceId }; result: {} }

  'push.set': { params: { subscription: PushSubscriptionData | null }; result: {} }

  /** Leaves a device-link package for `link.take`. Kept in memory for ten minutes. */
  'link.put': { params: { mailbox: string; body: Bytes }; result: {} }

  /** Reserves an upload of `parts` parts and `bytes` total ciphertext bytes. */
  'blob.create': { params: { parts: number; bytes: number }; result: { blob: string; expires: number } }

  /**
   * Deletes the account, its devices, vault, queue entries and memberships.
   * `signature` is by the account key over `signedStrings.accountDeletion`.
   */
  'account.delete': { params: { expires: number; signature: Bytes }; result: {} }
}

export type Ops = PublicOps & PrivateOps
export type OpName = keyof Ops
export type Params<O extends OpName> = Ops[O]['params']
export type Result<O extends OpName> = Ops[O]['result']

export type ErrorCode =
  | 'bad_request'
  | 'unauthorized'
  | 'forbidden'
  | 'not_found'
  | 'conflict'
  | 'too_large'
  | 'rate_limited'
  | 'full'
  | 'invite_required'
  | 'registration_closed'
  | 'internal'

export type Request = { [O in OpName]: { id: number; op: O } & Params<O> }[OpName]
export type Reply<O extends OpName = OpName> =
  | { re: number; ok: true; result: Result<O> }
  | { re: number; ok: false; error: ErrorCode }

/** Messages the server sends on its own over the WebSocket. */
export type ServerPush =
  | { ev: 'event'; event: GroupEvent }
  | { ev: 'inbox' }
  | { ev: 'ephemeral'; group: GroupId; from: DeviceId; body: Bytes }
  | { ev: 'voice'; group: GroupId; devices: DeviceId[] }
  | { ev: 'vault'; rev: number }
  /** This device was removed or the account deleted. */
  | { ev: 'revoked' }

/**
 * Content of a web push message. Deliberately empty of meaning: the service worker
 * wakes up, syncs and decrypts locally.
 */
export interface PushPayload {
  t: 'message' | 'call'
}
