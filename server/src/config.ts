import { resolve } from 'node:path'

export interface Config {
  port: number
  host: string
  dataDir: string
  webDir: string
  /** Without it the server trusts the Host header, which lets a malicious server replay tokens here. */
  publicUrl: URL | null
  serverName: string
  registration: 'open' | 'invite' | 'closed'
  inviteCode: string
  retentionDays: number
  maxFileBytes: number
  storageLimitBytes: number
  /** For the whole database: undelivered messages, groups and vaults. */
  messageLimitBytes: number
  /** Disk space left to everything else on the machine. */
  minFreeBytes: number
  /** All file transfers together. 0 means no limit. */
  fileBytesPerSecond: number
  trustProxy: 'cloudflare' | 'forwarded' | 'none'
  extraOrigins: string[]
  stunUrls: string[]
  turn:
    | { kind: 'shared-secret'; urls: string[]; secret: string }
    | { kind: 'cloudflare'; keyId: string; apiToken: string }
    | null
  pushContact: string
  androidFingerprints: string[]
  /** A push service on this machine. Only tests set it; no environment variable leads here. */
  testPush?: { host: string; ca: string }
}

/** Reads the environment and reports every problem at once instead of one per restart. */
export function loadConfig(env: NodeJS.ProcessEnv): Config {
  const problems: string[] = []

  // Compose files pass unset variables as empty strings.
  const text = (name: string, fallback = '') => env[name]?.trim() || fallback
  const list = (name: string, fallback = '') =>
    text(name, fallback).split(',').map((item) => item.trim()).filter(Boolean)
  const number = (name: string, fallback: number, min: number, max: number) => {
    const value = Number(text(name, String(fallback)))
    if (Number.isInteger(value) && value >= min && value <= max) return value
    problems.push(`${name} must be a whole number from ${min} to ${max}`)
    return fallback
  }
  const choice = <T extends string>(name: string, options: readonly [T, ...T[]]): T => {
    const value = text(name, options[0])
    const match = options.find((option) => option === value)
    if (!match) problems.push(`${name} must be one of: ${options.join(', ')}`)
    return match ?? options[0]
  }
  const matching = (name: string, values: string[], pattern: RegExp, expected: string) => {
    for (const value of values) if (!pattern.test(value)) problems.push(`${name}: "${value}" is not ${expected}`)
    return values
  }

  let publicUrl: URL | null = null
  if (text('PUBLIC_URL')) {
    publicUrl = URL.parse(text('PUBLIC_URL'))
    if (!publicUrl || !/^https?:$/.test(publicUrl.protocol) || publicUrl.pathname !== '/' || publicUrl.search) {
      problems.push('PUBLIC_URL must look like https://chat.example.org, without a path')
      publicUrl = null
    }
  }

  // Without it a sign-in token is only bound to whatever host the request names.
  if (env.NODE_ENV === 'production' && !text('PUBLIC_URL')) problems.push('PUBLIC_URL is required')

  const registration = choice('REGISTRATION', ['open', 'invite', 'closed'])
  const inviteCode = text('INVITE_CODE')
  if (registration === 'invite' && !inviteCode) problems.push('REGISTRATION=invite needs INVITE_CODE')

  const stunUrls = matching('STUN_URLS', list('STUN_URLS', 'stun:stun.cloudflare.com:3478'), /^stuns?:\S+$/, 'a stun: URL')
  const turnUrls = matching('TURN_URLS', list('TURN_URLS'), /^turns?:\S+$/, 'a turn: URL')
  const secret = text('TURN_SECRET')
  const keyId = text('CF_TURN_KEY_ID')
  const apiToken = text('CF_TURN_API_TOKEN')
  if (Boolean(turnUrls.length) !== Boolean(secret)) problems.push('TURN_URLS and TURN_SECRET must be set together')
  if (Boolean(keyId) !== Boolean(apiToken)) problems.push('CF_TURN_KEY_ID and CF_TURN_API_TOKEN must be set together')
  if (secret && keyId) problems.push('Configure either TURN_URLS or CF_TURN_KEY_ID, not both')

  const pushContact = text('PUSH_CONTACT', publicUrl?.protocol === 'https:' ? publicUrl.origin : 'mailto:admin@splince.invalid')
  if (!/^(mailto:\S+@\S+|https:\/\/\S+)$/.test(pushContact)) {
    problems.push('PUSH_CONTACT must be a mailto: address or an https: URL')
  }

  const config: Config = {
    port: number('PORT', 8080, 0, 65535),
    host: text('HOST', '0.0.0.0'),
    dataDir: resolve(text('DATA_DIR', './data')),
    webDir: resolve(text('WEB_DIR', resolve(import.meta.dirname, '../../web/dist'))),
    publicUrl,
    serverName: text('SERVER_NAME', publicUrl?.hostname ?? 'Splince'),
    registration,
    inviteCode,
    retentionDays: number('RETENTION_DAYS', 30, 1, 3650),
    maxFileBytes: number('MAX_FILE_MB', 200, 1, 100_000) * 1024 ** 2,
    storageLimitBytes: number('STORAGE_LIMIT_GB', 20, 1, 1_000_000) * 1024 ** 3,
    messageLimitBytes: number('MESSAGE_LIMIT_GB', 5, 1, 1_000_000) * 1024 ** 3,
    minFreeBytes: number('MIN_FREE_GB', 2, 0, 1_000_000) * 1024 ** 3,
    fileBytesPerSecond: (number('FILE_RATE_MBIT', 0, 0, 1_000_000) * 1_000_000) / 8,
    trustProxy: choice('TRUST_PROXY', ['none', 'cloudflare', 'forwarded']),
    extraOrigins: matching('EXTRA_ORIGINS', list('EXTRA_ORIGINS'), /^[a-z][a-z0-9+.-]*:\/\/[^\s/]+$/, 'an origin such as https://example.org'),
    stunUrls,
    turn: secret ? { kind: 'shared-secret', urls: turnUrls, secret } : keyId ? { kind: 'cloudflare', keyId, apiToken } : null,
    pushContact,
    androidFingerprints: matching(
      'ANDROID_APP_FINGERPRINTS', list('ANDROID_APP_FINGERPRINTS'), /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/, 'a SHA-256 fingerprint (AA:BB:…)'),
  }
  if (problems.length) throw new Error(`Invalid configuration:\n  - ${problems.join('\n  - ')}`)
  return config
}
