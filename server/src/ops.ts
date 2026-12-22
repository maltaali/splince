import manifest from '../package.json' with { type: 'json' }
import { LIMITS, PROTOCOL_VERSION } from '../../shared/protocol.ts'
import type { OpName, Params, PublicOps, Result } from '../../shared/protocol.ts'
import type { Accounts, Session } from './accounts.ts'
import type { Blobs } from './blobs.ts'
import type { Config } from './config.ts'
import { encode } from './db.ts'
import type { Db } from './db.ts'
import { ApiError } from './errors.ts'
import type { Groups } from './groups.ts'
import { iceServers } from './ice.ts'
import { OPEN_REGISTER, requestCost, storageAllowance } from './limits.ts'
import type { RateLimiter } from './limits.ts'
import type { Pusher } from './push.ts'
import { Connection } from './realtime.ts'
import type { Caller, Dispatch, Hub } from './realtime.ts'
import type { Storage } from './storage.ts'
import { array, boolean, bytes, derivedId, entries, integer, nullable, object, oneOf, optional, random128, string } from './validate.ts'
import type { Fields, Shape, Validator } from './validate.ts'

export interface Services {
  config: Config
  db: Db
  accounts: Accounts
  groups: Groups
  hub: Hub
  pusher: Pusher
  blobs: Blobs
  limits: RateLimiter
  storage: Storage
}

const MAILBOX_MS = 10 * 60_000
const MAILBOX_BYTES = 64 * 1024
const MAILBOX_COUNT = 1000

/** Operations that work without a session. `auth` is how a WebSocket gets one. */
type OpenOp = keyof PublicOps | 'auth'

/** An operation of the contract: a validator for each of its parameters and the code to run. */
interface Op<O extends OpName, Args extends unknown[]> {
  shape: { [K in keyof Params<O>]-?: Validator<unknown> }
  run: (request: unknown, ...args: Args) => Result<O> | Promise<Result<O>>
}

const define = <Args extends unknown[]>() => <S extends Shape, R>(shape: S, handle: (params: Fields<S>, ...args: Args) => R) => ({
  shape,
  run: (request: unknown, ...args: Args) => handle(object(shape)(request), ...args),
})
const open = define<[caller: Caller]>()
const signedIn = define<[session: Session, caller: Caller]>()

const publicKey = bytes(32, 32)
const signature = bytes(64, 64)
const group = random128
const seq = integer(0)
const body = bytes(LIMITS.eventBytes)
const state = bytes(LIMITS.stateBytes)
const keyPackage = bytes(LIMITS.keyPackageBytes)
/** Long enough to be unguessable, whatever encoding the client prefers. */
const token = string(/^[\w-]{16,64}$/)

export function createDispatch({ config, db, accounts, groups, hub, pusher, blobs, limits, storage }: Services): Dispatch {
  const mailboxes = new Map<string, Buffer>()

  /** Only a live connection can be looked at or take part in a call. */
  const requireConnection = (caller: Caller): Connection => {
    if (caller instanceof Connection) return caller
    throw new ApiError('bad_request')
  }

  /** Takes `bytes` from what an account may add to groups, the only part that no count bounds. */
  const store = (account: string, bytes: number) => {
    const newcomer = accounts.isNewcomer(account)
    storage.requireMessages(newcomer)
    limits.spend('stored', account, bytes, storageAllowance(config, newcomer).stored)
  }

  const publicOps: { [O in OpenOp]: Op<O, [Caller]> } = {
    config: open({}, () => ({
      protocol: PROTOCOL_VERSION,
      version: manifest.version,
      name: config.serverName,
      registration: config.registration,
      pushKey: pusher.publicKey,
      maxFileBytes: config.maxFileBytes,
      retentionDays: config.retentionDays,
      relay: config.turn !== null,
    })),

    register: open(
      {
        identity: object({ accountKey: publicKey, deviceKey: publicKey, certificate: signature }),
        invite: optional(string(/^.{0,200}$/)),
      },
      ({ identity, invite }, { address }) => {
        const isOpen = config.registration === 'open'
        limits.spend('register', address, 1, isOpen ? OPEN_REGISTER : undefined)
        if (!accounts.exists(identity.accountKey)) {
          storage.requireMessages(isOpen)
          if (isOpen) limits.spend('accounts', '')
        }
        return accounts.register(identity.accountKey, identity.deviceKey, identity.certificate, invite)
      }),

    'link.take': open({ mailbox: token }, ({ mailbox }) => {
      const content = mailboxes.get(mailbox)
      mailboxes.delete(mailbox)
      return { body: content ? encode(content) : null }
    }),

    auth: open({ token: string(/^.{1,200}$/) }, ({ token }, caller) => {
      const session = accounts.authenticate(token, caller.host)
      if (caller instanceof Connection) hub.signIn(caller, session)
      return session
    }),
  }

  const privateOps: { [O in Exclude<OpName, OpenOp>]: Op<O, [Session, Caller]> } = {
    active: signedIn({ active: boolean }, ({ active }, { device }, caller) => {
      requireConnection(caller).active = active
      if (active) pusher.quiet(device)
      return {}
    }),

    sync: signedIn({ known: optional(entries(group, seq, 5000)) }, ({ known = [] }, { account, device }) => ({
      ...groups.sync(device, known),
      vaultRev: db.get<{ rev: number }>('SELECT rev FROM vaults WHERE account = ?', account)?.rev ?? 0,
      keyPackages: countPackages(device),
    })),

    ack: signedIn(
      { cursors: optional(entries(group, seq, 5000)), inbox: optional(array(integer(1), 5000)) },
      ({ cursors = [], inbox = [] }, { device }) => {
        groups.ack(device, cursors, inbox)
        return {}
      }),

    'keys.upload': signedIn(
      { packages: array(keyPackage, LIMITS.keyPackagesPerDevice), lastResort: optional(keyPackage) },
      ({ packages, lastResort }, { account, device }) => db.transaction(() => {
        storage.requireMessages(accounts.isNewcomer(account))
        for (const item of packages) db.run('INSERT INTO key_packages (device, body) VALUES (?, ?)', device, item)
        // Beyond the limit the oldest go, since they expire first.
        db.run(
          `DELETE FROM key_packages WHERE device = ?1 AND id NOT IN
           (SELECT id FROM key_packages WHERE device = ?1 ORDER BY id DESC LIMIT ${LIMITS.keyPackagesPerDevice})`, device)
        if (lastResort) db.run('UPDATE devices SET last_resort = ? WHERE id = ?', lastResort, device)
        return { count: countPackages(device) }
      })),

    'keys.claim': signedIn(
      { account: derivedId, exclude: optional(array(derivedId, 100)) },
      ({ account, exclude = [] }, caller) => {
        // Two limits: one against harvesting, one against emptying a single person's stock.
        limits.spend('claim', caller.account)
        limits.spend('claimTarget', `${caller.account}:${account}`)
        return db.transaction(() => {
          const devices = accounts.devices(account)
          if (!devices.length) throw new ApiError('not_found')
          return {
            devices: devices.filter((device) => !exclude.includes(device)).flatMap((device) => {
              const found = takePackage(device)
              return found ? { device, keyPackage: encode(found) } : []
            }),
          }
        })
      }),

    'group.create': signedIn({ group, info: state }, ({ group, info }, { account, device }) => {
      limits.spend('createGroup', account)
      store(account, info.length)
      groups.create(group, device, info)
      return {}
    }),

    'group.commit': signedIn(
      {
        group,
        after: seq,
        body,
        info: state,
        add: optional(array(object({ device: derivedId, welcome: state }), LIMITS.groupDevices)),
        remove: optional(array(derivedId, LIMITS.groupDevices)),
      },
      (commit, { account, device }) => {
        const { group, add = [], remove = [] } = commit
        const welcomes = add.reduce((sum, { welcome }) => sum + welcome.length, 0)
        store(account, commit.body.length + welcomes + groups.infoGrowth(group, commit.info.length))
        const own = accounts.devices(account)
        limits.spend('invite', account, add.filter((member) => !own.includes(member.device)).length)
        const leaving = remove.filter((member) => groups.has(group, member))
        const event = groups.commit(device, commit)
        // The new members got a welcome instead; they cannot read the commit that added them.
        hub.broadcast(group, { ev: 'event', event }, add.map((member) => member.device))
        for (const member of leaving) if (!groups.has(group, member)) expel(group, member)
        for (const { device } of add) {
          hub.send(device, { ev: 'inbox' })
          hub.announceRoom(group, device)
        }
        return { seq: event.seq }
      }),

    'group.send': signedIn(
      { group, body, nonce: token, notify: optional(oneOf('message', 'call')) },
      ({ group, body, nonce, notify }, { account, device }) => {
        store(account, body.length)
        if (notify === 'call') limits.spend('ring', account)
        const { event, repeated } = groups.send(group, device, body, nonce)
        if (!repeated) {
          hub.broadcast(group, { ev: 'event', event })
          if (notify) pusher.notify(group, account, notify)
        }
        return { seq: event.seq, ts: event.ts }
      }),

    'group.info': signedIn({ group }, ({ group }, { account }) => {
      groups.requireAccount(group, account)
      return groups.info(group)
    }),

    'group.join': signedIn({ group, after: seq, body, info: state }, (commit, { account, device }) => {
      store(account, commit.body.length + groups.infoGrowth(commit.group, commit.info.length))
      const event = groups.join(device, account, commit)
      hub.broadcast(commit.group, { ev: 'event', event })
      hub.announceRoom(commit.group, device)
      return { seq: event.seq }
    }),

    'group.leave': signedIn({ group, device: optional(boolean) }, ({ group, device: only }, { account, device }) => {
      groups.leave(group, account, only ? device : undefined).forEach((member) => expel(group, member))
      return {}
    }),

    'group.push': signedIn({ group, enabled: boolean }, ({ group, enabled }, { device }) => {
      groups.setPush(group, device, enabled)
      return {}
    }),

    'group.ephemeral': signedIn(
      { group, body: bytes(LIMITS.ephemeralBytes), to: optional(derivedId) },
      ({ group, body, to }, { device }) => {
        groups.requireMember(group, device)
        const frame = { ev: 'ephemeral', group, from: device, body: encode(body) } as const
        if (to === undefined) {
          limits.spend('fanout', device, body.length * groups.members(group).length)
          hub.broadcast(group, frame, [device])
        }
        else if (groups.has(group, to)) hub.send(to, frame)
        return {}
      }),

    'voice.join': signedIn({ group }, async ({ group }, { account, device }, caller) => {
      const connection = requireConnection(caller)
      groups.requireMember(group, device)
      if (config.turn) limits.spend('relay', account)
      const ice = await iceServers(config)
      // Fetching credentials took time in which the socket or the membership may have ended.
      if (connection.socket.readyState !== connection.socket.OPEN) throw new ApiError('unauthorized')
      groups.requireMember(group, device)
      return { devices: hub.joinVoice(group, device, connection), ice }
    }),

    'voice.leave': signedIn({ group }, ({ group }, { device }) => {
      hub.leaveVoice(device, group)
      return {}
    }),

    'vault.get': signedIn({}, (_, { account }) => {
      const vault = db.get<{ rev: number; body: Uint8Array }>('SELECT rev, body FROM vaults WHERE account = ?', account)
      return vault ? { rev: vault.rev, body: encode(vault.body) } : { rev: 0, body: null }
    }),

    'vault.put': signedIn({ rev: seq, body: state }, ({ rev, body }, { account, device }) => {
      storage.requireMessages(accounts.isNewcomer(account))
      const written = rev === 0
        ? db.run('INSERT INTO vaults (account, rev, body) VALUES (?, 1, ?) ON CONFLICT DO NOTHING', account, body)
        : db.run('UPDATE vaults SET rev = rev + 1, body = ? WHERE account = ? AND rev = ?', body, account, rev)
      if (!written) throw new ApiError('conflict')
      for (const other of accounts.devices(account)) if (other !== device) hub.send(other, { ev: 'vault', rev: rev + 1 })
      return { rev: rev + 1 }
    }),

    'devices.list': signedIn({}, (_, { account }) => accounts.list(account)),

    'devices.remove': signedIn({ device: derivedId }, ({ device }, { account }) => {
      accounts.removeDevice(account, device)
      hub.revoke(device)
      return {}
    }),

    'push.set': signedIn(
      {
        subscription: nullable(object({
          endpoint: string(/^https:\/\/\S{1,2000}$/),
          keys: object({ p256dh: string(/^[\w-]{87}$/), auth: string(/^[\w-]{22}$/) }),
        })),
      },
      ({ subscription }, { device }) => {
        pusher.subscribe(device, subscription)
        return {}
      }),

    'link.put': signedIn({ mailbox: token, body: bytes(MAILBOX_BYTES) }, ({ mailbox, body }, { account }) => {
      limits.spend('link', account)
      if (mailboxes.has(mailbox)) throw new ApiError('conflict')
      if (mailboxes.size >= MAILBOX_COUNT) throw new ApiError('full')
      mailboxes.set(mailbox, body)
      setTimeout(() => {
        if (mailboxes.get(mailbox) === body) mailboxes.delete(mailbox)
      }, MAILBOX_MS).unref()
      return {}
    }),

    'blob.create': signedIn({ parts: integer(1, 100_000), bytes: integer(1) }, ({ parts, bytes }, { account }) => {
      const newcomer = accounts.isNewcomer(account)
      const { uploaded } = storageAllowance(config, newcomer)
      // A single file larger than the whole allowance is still possible.
      limits.spend('uploaded', account, Math.min(bytes, uploaded[0]), uploaded)
      return blobs.create(account, parts, bytes, newcomer)
    }),

    'account.delete': signedIn({ expires: integer(0), signature }, ({ expires, signature }, { account }, { host }) => {
      const devices = accounts.devices(account)
      accounts.deleteAccount(account, host, expires, signature)
      devices.forEach((device) => hub.revoke(device))
      return {}
    }),
  }

  function countPackages(device: string): number {
    return db.get<{ count: number }>('SELECT count(*) AS count FROM key_packages WHERE device = ?', device)!.count
  }

  function takePackage(device: string): Uint8Array | null {
    const single = db.get<{ body: Uint8Array }>(
      'DELETE FROM key_packages WHERE id = (SELECT min(id) FROM key_packages WHERE device = ?) RETURNING body', device)
    return single?.body
      ?? db.get<{ body: Uint8Array | null }>('SELECT last_resort AS body FROM devices WHERE id = ?', device)?.body ?? null
  }

  /** The contract has no push for "you were removed", so the device is asked to sync, which tells it. */
  function expel(group: string, device: string): void {
    hub.leaveVoice(device, group)
    hub.send(device, { ev: 'inbox' })
  }

  const isOpen = (op: string): op is OpenOp => Object.hasOwn(publicOps, op)
  const isPrivate = (op: string): op is Exclude<OpName, OpenOp> => Object.hasOwn(privateOps, op)

  return async (request, size, caller) => {
    const op = typeof request.op === 'string' ? request.op : ''
    try {
      if (isOpen(op)) {
        limits.spend('public', caller.address)
        return await publicOps[op].run(request, caller)
      }
      const { session } = caller
      if (!session) throw new ApiError('unauthorized')
      if (!isPrivate(op)) throw new ApiError('bad_request')
      // Call signalling comes in bursts and must not compete with messages.
      limits.spend(op === 'group.ephemeral' ? 'ephemeral' : 'request', session.device, requestCost(size))
      return await privateOps[op].run(request, session, caller)
    } catch (error) {
      if (error instanceof ApiError) throw error
      console.error(`Operation ${op} failed:`, error)
      throw new ApiError('internal')
    }
  }
}
