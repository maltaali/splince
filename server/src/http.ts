import { createServer } from 'node:http'
import type { IncomingMessage, Server, ServerResponse } from 'node:http'
import { pipeline } from 'node:stream/promises'
import { WebSocketServer } from 'ws'
import type { ErrorCode } from '../../shared/protocol.ts'
import type { Config } from './config.ts'
import { ApiError } from './errors.ts'
import { addressKey } from './limits.ts'
import type { Services } from './ops.ts'
import { ANONYMOUS_BYTES, Connection } from './realtime.ts'
import type { Dispatch } from './realtime.ts'
import { serveStatic } from './static.ts'
import { isRecord } from './validate.ts'

/** A commit with group info and a stack of welcomes, in base64. */
const MAX_REQUEST = 8 * 1024 ** 2
const MAX_ANONYMOUS_SOCKETS = 50
const DESKTOP_ORIGIN = 'app://splince'
/** `applicationId` in android/app/build.gradle.kts. */
const ANDROID_PACKAGE = 'com.maltasphere.splince'

const STATUS: Record<ErrorCode, number> = {
  bad_request: 400,
  unauthorized: 401,
  forbidden: 403,
  invite_required: 403,
  registration_closed: 403,
  not_found: 404,
  conflict: 409,
  full: 409,
  too_large: 413,
  rate_limited: 429,
  internal: 500,
}

type HttpServices = Pick<Services, 'config' | 'accounts' | 'blobs' | 'hub' | 'limits' | 'storage'> & { dispatch: Dispatch }

export function createHttpServer({ config, accounts, blobs, hub, limits, storage, dispatch }: HttpServices): Server {
  const sockets = new WebSocketServer({ noServer: true, maxPayload: MAX_REQUEST, perMessageDeflate: false, clientTracking: false })

  const server = createServer((req, res) => {
    handle(req, res).catch((error: unknown) => {
      if (!(error instanceof ApiError) && !isDisconnect(error)) console.error('Request failed:', error)
      if (res.headersSent) return void res.destroy()
      // The rest of an unread body would otherwise be taken for the next request.
      if (!req.complete) res.setHeader('connection', 'close')
      sendError(res, error instanceof ApiError ? error.code : 'internal')
    })
  })

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const path = pathOf(req)
    const host = hostOf(req)
    for (const [name, value] of Object.entries(securityHeaders(config, host, path))) res.setHeader(name, value)

    if (path === '/.well-known/assetlinks.json' && config.androidFingerprints.length) {
      return sendJson(res, 200, assetLinks(config.androidFingerprints))
    }
    // Encryption is only available to pages served over HTTPS. Other proxies redirect by themselves.
    if (!path.startsWith('/api/') && cameUnencrypted(req, config) && req.url?.startsWith('/')) {
      return void res.writeHead(308, { location: config.publicUrl!.origin + req.url }).end()
    }
    if (!path.startsWith('/api/')) return serveStatic(config.webDir, path, req, res)

    res.setHeader('cache-control', 'no-store')
    if (path === '/api/health') return sendJson(res, 200, { ok: true })

    res.setHeader('vary', 'origin')
    const { origin } = req.headers
    if (!isAllowedOrigin(config, origin, host)) throw new ApiError('forbidden')
    if (origin) {
      res.setHeader('access-control-allow-origin', origin)
      res.setHeader('cross-origin-resource-policy', 'cross-origin')
    }
    if (req.method === 'OPTIONS') {
      return void res.writeHead(204, {
        'access-control-allow-methods': 'GET, POST, PUT',
        'access-control-allow-headers': 'authorization, content-type',
        'access-control-max-age': '86400',
      }).end()
    }

    const address = addressOf(req, config)
    if (path === '/api/config' && req.method === 'GET') {
      return sendJson(res, 200, await dispatch({ op: 'config' }, 0, { address, host, session: null }))
    }
    if (path === '/api/rpc' && req.method === 'POST') {
      const session = req.headers.authorization === undefined ? null : signIn(req, address, host)
      const text = await readText(req, session ? MAX_REQUEST : ANONYMOUS_BYTES)
      return sendJson(res, 200, { ok: true, result: await dispatch(parseRequest(text), text.length, { address, host, session }) })
    }

    const [, blob, part] = /^\/api\/blobs\/([\w-]{22})\/(\d{1,6})$/.exec(path) ?? []
    if (!blob || !part || (req.method !== 'GET' && req.method !== 'PUT')) throw new ApiError('not_found')
    const { account, device } = signIn(req, address, host)
    limits.spend('blob', device)
    if (req.method === 'PUT') {
      const length = req.headers['content-length']
      await blobs.write(account, blob, Number(part), length === undefined ? undefined : Number(length), req)
      return sendJson(res, 200, { ok: true, result: {} })
    }
    const { size, open } = await blobs.read(blob, Number(part))
    res.writeHead(200, {
      'content-type': 'application/octet-stream',
      'content-length': size,
      'cache-control': `private, max-age=${config.retentionDays * 86_400}, immutable`,
    })
    await pipeline(open(), storage.paced, res)
  }

  function signIn(req: IncomingMessage, address: string, host: string) {
    limits.spend('authenticate', address)
    return accounts.authenticate(/^Bearer (\S+)$/.exec(req.headers.authorization ?? '')?.[1] ?? '', host)
  }

  server.on('upgrade', (req, socket, head) => {
    socket.on('error', () => socket.destroy())
    const refuse = (code: ErrorCode) => socket.end(`HTTP/1.1 ${STATUS[code]} ${code}\r\nConnection: close\r\n\r\n`)
    try {
      const host = hostOf(req)
      const address = addressOf(req, config)
      if (pathOf(req) !== '/api/ws') throw new ApiError('not_found')
      if (!isAllowedOrigin(config, req.headers.origin, host)) throw new ApiError('forbidden')
      limits.spend('connect', address)
      if (hub.anonymousFrom(address) >= MAX_ANONYMOUS_SOCKETS) throw new ApiError('rate_limited')
      sockets.handleUpgrade(req, socket, head, (webSocket) => hub.accept(new Connection(webSocket, address, host), dispatch))
    } catch (error) {
      if (!(error instanceof ApiError)) console.error('Upgrade failed:', error)
      refuse(error instanceof ApiError ? error.code : 'internal')
    }
  })

  return server
}

const pathOf = (req: IncomingMessage) => (req.url ?? '/').split('?', 1)[0] ?? '/'

/** The Host header ends up in signatures and in the content security policy, so its form is checked. */
function hostOf(req: IncomingMessage): string {
  const host = req.headers.host?.toLowerCase() ?? ''
  if (!/^([a-z0-9._-]+|\[[0-9a-f:.]+\])(:\d{1,5})?$/.test(host)) throw new ApiError('bad_request')
  return host
}

/** Used for rate limits only, never stored or logged. */
function addressOf(req: IncomingMessage, { trustProxy }: Config): string {
  const header = trustProxy === 'cloudflare' ? req.headers['cf-connecting-ip'] : trustProxy === 'forwarded' ? req.headers['x-forwarded-for'] : ''
  // Only the last entry was written by our own proxy; the client can make up the others.
  const forwarded = String(header ?? '').split(',').at(-1)?.trim()
  return addressKey(forwarded || (req.socket.remoteAddress ?? ''))
}

const cameUnencrypted = (req: IncomingMessage, { publicUrl, trustProxy }: Config): boolean =>
  publicUrl?.protocol === 'https:' && trustProxy === 'cloudflare' && String(req.headers['cf-visitor']).includes('"http"')

function isAllowedOrigin({ publicUrl, extraOrigins }: Config, origin: string | undefined, host: string): boolean {
  if (origin === undefined || origin === DESKTOP_ORIGIN || extraOrigins.includes(origin)) return true
  return publicUrl ? origin === publicUrl.origin : origin === `https://${host}` || origin === `http://${host}`
}

function securityHeaders({ publicUrl }: Config, host: string, path: string): Record<string, string> {
  // Older Safari versions do not count WebSockets as 'self'.
  const sockets = publicUrl ? publicUrl.origin.replace(/^http/, 'ws') : `ws://${host} wss://${host}`
  const app = [
    "default-src 'none'",
    "script-src 'self' 'wasm-unsafe-eval'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' blob: data:",
    "media-src 'self' blob:",
    "font-src 'self'",
    `connect-src 'self' ${sockets}`,
    "worker-src 'self'",
    "manifest-src 'self'",
  ]
  const policy = path.startsWith('/api/') ? ["default-src 'none'"] : app
  return {
    'content-security-policy': [...policy, "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'"].join('; '),
    'cross-origin-opener-policy': 'same-origin',
    'cross-origin-resource-policy': 'same-origin',
    'referrer-policy': 'no-referrer',
    'permissions-policy':
      'microphone=(self), camera=(self), screen-wake-lock=(self), geolocation=(), payment=(), usb=(), serial=(), hid=(), midi=()',
    'x-content-type-options': 'nosniff',
    ...(publicUrl?.protocol === 'https:' && { 'strict-transport-security': 'max-age=31536000' }),
  }
}

/** Lets the Android app show this server without browser controls. */
function assetLinks(fingerprints: string[]) {
  return [{
    relation: ['delegate_permission/common.handle_all_urls'],
    target: { namespace: 'android_app', package_name: ANDROID_PACKAGE, sha256_cert_fingerprints: fingerprints },
  }]
}

async function readText(req: IncomingMessage, limit: number): Promise<string> {
  if (Number(req.headers['content-length'] ?? 0) > limit) throw new ApiError('too_large')
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length
    if (size > limit) throw new ApiError('too_large')
    chunks.push(chunk)
  }
  return Buffer.concat(chunks).toString('utf8')
}

function parseRequest(text: string): Record<string, unknown> {
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    throw new ApiError('bad_request')
  }
  if (!isRecord(value)) throw new ApiError('bad_request')
  return value
}

function sendJson(res: ServerResponse, status: number, value: unknown): void {
  const text = JSON.stringify(value)
  res.writeHead(status, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(text) }).end(text)
}

function sendError(res: ServerResponse, code: ErrorCode): void {
  sendJson(res, STATUS[code], { ok: false, error: code })
}

/** Clients that go away in the middle of a transfer are normal. */
function isDisconnect(error: unknown): boolean {
  return error instanceof Error && 'code' in error && ['ERR_STREAM_PREMATURE_CLOSE', 'ECONNRESET', 'EPIPE'].includes(String(error.code))
}
