import { createHmac, randomBytes } from 'node:crypto'
import type { Config } from './config.ts'
import { ApiError } from './errors.ts'

type Allowance = readonly [burst: number, refill: number]

/** With open registration a mobile network's shared address must still do, so this alone stops nobody. */
export const OPEN_REGISTER: Allowance = [10, 1 / 600]
/** New accounts on the whole server, however many addresses they come from. */
export const OPEN_ACCOUNTS: Allowance = [300, 1 / 120]

/** Token buckets as [burst, refill per second]. Keys are held in memory only. */
const RULES = {
  // Per client address.
  connect: [120, 2],
  public: [120, 2],
  register: [20, 1 / 30],
  /** For the whole server, only with open registration. */
  accounts: OPEN_ACCOUNTS,
  authenticate: [600, 20],
  // Per device. Large requests cost more, see `requestCost`.
  request: [600, 100],
  ephemeral: [600, 60],
  blob: [400, 20],
  // Per account.
  claim: [100, 1 / 10],
  claimTarget: [10, 1 / 60],
  createGroup: [100, 1 / 10],
  link: [10, 1 / 60],
  /** Devices of other people added to groups. Each of them has to look at the invitation. */
  invite: [400, 1 / 10],
  ring: [20, 1 / 15],
  /** Joining a call hands out relay credentials, which cost the operator traffic. */
  relay: [30, 1 / 20],
  uploaded: [4 * 1024 ** 3, 64 * 1024],
  /** Bytes sent out for frames to a whole group, per device. */
  fanout: [64 * 1024 ** 2, 2 * 1024 ** 2],
  /** Bytes appended to group logs and inboxes, the only storage without another bound. */
  stored: [64 * 1024 ** 2, 64 * 1024],
} as const satisfies Record<string, Allowance>

export type Rule = keyof typeof RULES

/**
 * What one account may store. Where anyone can register, an account gets a twentieth of the space
 * at once and again per retention period, and a tenth of that in its first days.
 */
export function storageAllowance(
  { registration, storageLimitBytes, retentionDays }: Config, newcomer: boolean,
): { uploaded: Allowance; stored: Allowance } {
  if (registration !== 'open') return { uploaded: RULES.uploaded, stored: RULES.stored }
  const scale = newcomer ? 0.1 : 1
  const share = (storageLimitBytes / 20) * scale
  return {
    uploaded: [share, share / (retentionDays * 86_400)],
    stored: [RULES.stored[0] * scale, 512 * scale],
  }
}

export const requestCost = (length: number) => 1 + Math.floor(length / 32_768)

export class RateLimiter {
  readonly #buckets = new Map<string, { allowance: Allowance; tokens: number; at: number }>()

  /** Takes `cost` tokens or throws `rate_limited`. */
  spend(rule: Rule, key: string, cost = 1, allowance: Allowance = RULES[rule]): void {
    const [burst, refill] = allowance
    const now = Date.now()
    const name = `${rule}:${key}`
    const bucket = this.#buckets.get(name) ?? { tokens: burst, at: now }
    const tokens = Math.min(burst, bucket.tokens + ((now - bucket.at) / 1000) * refill)
    if (tokens < cost) throw new ApiError('rate_limited')
    this.#buckets.set(name, { allowance, tokens: tokens - cost, at: now })
  }

  /** Forgets buckets that have refilled, and with them the addresses in their keys. */
  sweep(): void {
    const now = Date.now()
    for (const [name, { allowance, tokens, at }] of this.#buckets) {
      const [burst, refill] = allowance
      if (tokens + ((now - at) / 1000) * refill >= burst) this.#buckets.delete(name)
    }
  }
}

/** Lives in memory only and is new after every start. */
const ADDRESS_SECRET = randomBytes(32)

/** What the limits remember of an address: enough to recognise it, not to read it. */
export const addressTag = (ip: string): string =>
  createHmac('sha256', ADDRESS_SECRET).update(addressKey(ip)).digest('base64url').slice(0, 22)

/** One key per IPv4 address or IPv6 /64, the smallest block a single customer usually controls. */
export function addressKey(ip: string): string {
  const v4 = ip.replace(/^::ffff:(?=\d+\.)/i, '')
  if (!v4.includes(':')) return v4
  const [head = '', tail] = v4.split('::')
  const left = head.split(':').filter(Boolean)
  const right = tail?.split(':').filter(Boolean) ?? []
  const zeros = tail === undefined ? 0 : Math.max(0, 8 - left.length - right.length)
  return [...left, ...Array<string>(zeros).fill('0'), ...right].slice(0, 4).join(':')
}
