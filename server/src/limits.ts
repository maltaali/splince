import { ApiError } from './errors.ts'

/** One account may fill this much of the disk at once. A single larger file is still possible. */
export const UPLOAD_BURST = 4 * 1024 ** 3

/** Token buckets as [burst, refill per second]. Keys are held in memory only. */
const RULES = {
  // Per client address.
  connect: [120, 2],
  public: [120, 2],
  register: [20, 1 / 30],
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
  uploaded: [UPLOAD_BURST, 64 * 1024],
  /** Bytes sent out for frames to a whole group, per device. */
  fanout: [64 * 1024 ** 2, 2 * 1024 ** 2],
  /** Bytes appended to group logs and inboxes, the only storage without another bound. */
  stored: [64 * 1024 ** 2, 64 * 1024],
} as const satisfies Record<string, readonly [number, number]>

export type Rule = keyof typeof RULES

export const requestCost = (length: number) => 1 + Math.floor(length / 32_768)

export class RateLimiter {
  readonly #buckets = new Map<string, { rule: Rule; tokens: number; at: number }>()

  /** Takes `cost` tokens or throws `rate_limited`. */
  spend(rule: Rule, key: string, cost = 1): void {
    const [burst, refill] = RULES[rule]
    const now = Date.now()
    const name = `${rule}:${key}`
    const bucket = this.#buckets.get(name) ?? { rule, tokens: burst, at: now }
    const tokens = Math.min(burst, bucket.tokens + ((now - bucket.at) / 1000) * refill)
    if (tokens < cost) throw new ApiError('rate_limited')
    this.#buckets.set(name, { rule, tokens: tokens - cost, at: now })
  }

  /** Forgets buckets that have refilled, and with them the addresses in their keys. */
  sweep(): void {
    const now = Date.now()
    for (const [name, { rule, tokens, at }] of this.#buckets) {
      const [burst, refill] = RULES[rule]
      if (tokens + ((now - at) / 1000) * refill >= burst) this.#buckets.delete(name)
    }
  }
}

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
