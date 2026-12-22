import { lookup } from 'node:dns'
import { readFileSync, writeFileSync } from 'node:fs'
import { Agent } from 'node:https'
import { BlockList } from 'node:net'
import type { LookupFunction } from 'node:net'
import { join } from 'node:path'
import * as webPush from 'web-push'
import type { VapidKeys } from 'web-push'
import type { PushPayload, PushSubscriptionData } from '../../shared/protocol.ts'
import type { Config } from './config.ts'
import type { Db } from './db.ts'
import { ApiError } from './errors.ts'
import type { Hub } from './realtime.ts'

type Kind = PushPayload['t']

/** The push services of all current browsers. Anything else could be a way to make us call internal hosts. */
const PUSH_HOSTS = /^(fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|[a-z0-9-]+(\.[a-z0-9-]+)*\.(push\.apple\.com|push\.services\.mozilla\.com|notify\.windows\.com))$/
const INTERVAL_MS = 1000
const CALL_TTL = 45

const PRIVATE = new BlockList()
for (const [net, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 4], ['240.0.0.0', 4],
] as const) PRIVATE.addSubnet(net, prefix, 'ipv4')
for (const [net, prefix] of [['::', 127], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8]] as const) {
  PRIVATE.addSubnet(net, prefix, 'ipv6')
}

/** Resolves like `dns.lookup` but refuses names that point into a private network. */
export const publicLookup: LookupFunction = (hostname, options, callback) => {
  lookup(hostname, { ...options, all: true }, (error, addresses) => {
    const [first] = addresses ?? []
    if (error || !first) return callback(error ?? new Error('No address found'), '', 0)
    if (addresses.some(({ address, family }) => PRIVATE.check(address, family === 6 ? 'ipv6' : 'ipv4'))) {
      return callback(new Error('A push service resolved to a private address'), '', 0)
    }
    return options.all ? callback(null, addresses) : callback(null, first.address, first.family)
  })
}

/** Wakes devices that are not looking. Says that something happened, never what or where. */
export class Pusher {
  readonly #config: Config
  readonly #db: Db
  readonly #hub: Hub
  readonly #vapid: VapidKeys
  readonly #agent: Agent
  /** Devices that got a push within the last second, with the one to send when it is over. */
  readonly #cooling = new Map<string, { timer: NodeJS.Timeout; next: Kind | null }>()
  readonly #sending = new Set<Promise<void>>()

  constructor(config: Config, db: Db, hub: Hub) {
    this.#config = config
    this.#db = db
    this.#hub = hub
    this.#vapid = loadKeys(join(config.dataDir, 'vapid.json'))
    this.#agent = new Agent(
      config.testPush ? { ca: config.testPush.ca } : { lookup: publicLookup, keepAlive: true, maxSockets: 50 })
  }

  get publicKey(): string {
    return this.#vapid.publicKey
  }

  /** Accepts only addresses that can belong to a known push service. */
  subscribe(device: string, subscription: PushSubscriptionData | null): void {
    if (subscription) {
      const url = URL.parse(subscription.endpoint)
      const known = url && (url.hostname === this.#config.testPush?.host || (PUSH_HOSTS.test(url.hostname) && !url.port))
      if (!known || url.protocol !== 'https:' || url.username || url.password) throw new ApiError('bad_request')
    } else {
      this.quiet(device)
    }
    this.#db.run('UPDATE devices SET push = ? WHERE id = ?', subscription && JSON.stringify(subscription), device)
  }

  /** Notifies the devices of all other accounts in the group that want it and are not in use. */
  notify(group: string, sender: string, kind: Kind): void {
    const devices = this.#db.all<{ id: string }>(
      `SELECT d.id FROM members m JOIN devices d ON d.id = m.device
       WHERE m.group_id = ? AND m.push = 1 AND d.push IS NOT NULL AND d.account <> ?`, group, sender)
    for (const { id } of devices) if (!this.#hub.isActive(id)) this.#enqueue(id, kind)
  }

  /** Drops what is waiting for a device, because its user is looking now. */
  quiet(device: string): void {
    const cooling = this.#cooling.get(device)
    if (cooling) cooling.next = null
  }

  /** At most one push per second and device. The last one of a burst always goes out. */
  #enqueue(device: string, kind: Kind): void {
    const cooling = this.#cooling.get(device)
    if (cooling) {
      if (cooling.next !== 'call') cooling.next = kind
      return
    }
    this.#cooling.set(device, { next: null, timer: setTimeout(() => this.#cooled(device), INTERVAL_MS).unref() })
    this.#track(this.#deliver(device, kind))
  }

  #cooled(device: string): void {
    const next = this.#cooling.get(device)?.next
    this.#cooling.delete(device)
    if (next) this.#enqueue(device, next)
  }

  #track(delivery: Promise<void>): void {
    this.#sending.add(delivery)
    void delivery.finally(() => this.#sending.delete(delivery))
  }

  async #deliver(device: string, kind: Kind): Promise<void> {
    const stored = this.#db.get<{ push: string | null }>('SELECT push FROM devices WHERE id = ?', device)?.push
    if (!stored) return
    try {
      await webPush.sendNotification(JSON.parse(stored) as PushSubscriptionData, JSON.stringify({ t: kind } satisfies PushPayload), {
        vapidDetails: { subject: this.#config.pushContact, ...this.#vapid },
        TTL: kind === 'call' ? CALL_TTL : this.#config.retentionDays * 86_400,
        urgency: 'high',
        timeout: 10_000,
        agent: this.#agent,
      })
    } catch (error) {
      const status = error instanceof webPush.WebPushError ? error.statusCode : 0
      if (status === 404 || status === 410) {
        // Compared, because the device may have subscribed anew in the meantime.
        this.#db.run('UPDATE devices SET push = NULL WHERE id = ? AND push = ?', device, stored)
      } else {
        const code = error instanceof Error && 'code' in error ? error.code : 'unknown error'
        console.warn(`A push message was not delivered (${status || code})`)
      }
    }
  }

  /** Sends what is still waiting, then stops. */
  async close(): Promise<void> {
    for (const [device, { timer, next }] of this.#cooling) {
      clearTimeout(timer)
      if (next) this.#track(this.#deliver(device, next))
    }
    this.#cooling.clear()
    await Promise.all(this.#sending)
    this.#agent.destroy()
  }
}

/** Subscriptions are bound to this key pair, so it has to stay the same for the life of the server. */
function loadKeys(file: string): VapidKeys {
  try {
    writeFileSync(file, JSON.stringify(webPush.generateVAPIDKeys()), { flag: 'wx', mode: 0o600 })
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) throw error
  }
  return JSON.parse(readFileSync(file, 'utf8')) as VapidKeys
}
