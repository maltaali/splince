/** Connection to the server: one WebSocket with automatic reconnection, HTTP where there is none. */
import type {
  ErrorCode, GroupEvent, OpName, Params, Result, ServerPush,
} from '../../../shared/protocol.ts'
import type { Buf } from './bytes.ts'
import { createToken, type Secrets } from './identity.ts'

export class ServerError extends Error {
  readonly code: ErrorCode
  constructor(code: ErrorCode, op = '') {
    super(`${op} ${code}`.trim())
    this.code = code
  }
}
/** The server could not be reached; the call may or may not have happened. */
export class Offline extends Error {}

export type Status = 'online' | 'connecting' | 'offline'

/** Calls made before the server knows this device. */
const PUBLIC = new Set<OpName>(['config', 'register', 'link.take'])

interface Waiting {
  op: OpName
  resolve: (result: unknown) => void
  reject: (error: Error) => void
}

export class Network {
  readonly origin: string
  onPush: (push: ServerPush) => void = () => {}
  onStatus: (status: Status) => void = () => {}
  onReady: () => void = () => {}

  #secrets: Secrets | null = null
  #token = { token: '', expires: 0 }
  #socket: WebSocket | null = null
  #ready = false
  #wanted = false
  #nextId = 1
  #waiting = new Map<number, Waiting>()
  #attempt = 0
  #timer: ReturnType<typeof setTimeout> | undefined

  constructor(origin: string) {
    this.origin = origin.replace(/\/$/, '')
  }

  get host() {
    return new URL(this.origin).host
  }

  authenticate(secrets: Secrets | null) {
    this.#secrets = secrets
    this.#token = { token: '', expires: 0 }
  }

  #freshToken(): string {
    if (!this.#secrets) throw new ServerError('unauthorized')
    if (this.#token.expires < Date.now() / 1000 + 120)
      this.#token = createToken(this.#secrets, this.host)
    return this.#token.token
  }

  // ─── Calls ─────────────────────────────────────────────────────────────────

  async call<O extends OpName>(op: O, params: Params<O>): Promise<Result<O>> {
    return this.#ready ? this.#viaSocket(op, params) : this.#viaHttp(op, params)
  }

  #viaSocket<O extends OpName>(op: O, params: Params<O>): Promise<Result<O>> {
    const id = this.#nextId++
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.#waiting.delete(id)
        reject(new Offline(op))
        this.#socket?.close()
      }, 20_000)
      const settle = <T>(finish: (value: T) => void) => (value: T) => {
        clearTimeout(timeout)
        finish(value)
      }
      this.#waiting.set(id, {
        op,
        resolve: settle(resolve as (result: unknown) => void),
        reject: settle(reject),
      })
      this.#socket!.send(JSON.stringify({ id, op, ...params }))
    })
  }

  async #viaHttp<O extends OpName>(op: O, params: Params<O>): Promise<Result<O>> {
    const headers: Record<string, string> = { 'content-type': 'application/json' }
    if (this.#secrets && !PUBLIC.has(op)) headers.authorization = `Bearer ${this.#freshToken()}`
    const response = await this.#fetch('/api/rpc', {
      method: 'POST',
      headers,
      body: JSON.stringify({ op, ...params }),
    })
    const reply = await response.json().catch(() => null)
    if (!reply) throw new Offline(op)
    if (!reply.ok) throw new ServerError(reply.error, op)
    return reply.result
  }

  async #fetch(path: string, init: RequestInit): Promise<Response> {
    try {
      return await fetch(this.origin + path, { ...init, cache: 'no-store', credentials: 'omit' })
    } catch {
      throw new Offline(path)
    }
  }

  async putPart(blob: string, part: number, body: Buf, signal?: AbortSignal): Promise<void> {
    const response = await this.#fetch(`/api/blobs/${blob}/${part}`, {
      method: 'PUT',
      headers: {
        authorization: `Bearer ${this.#freshToken()}`,
        'content-type': 'application/octet-stream',
      },
      body,
      signal,
    })
    if (!response.ok) throw new Offline(`upload ${response.status}`)
  }

  async getPart(blob: string, part: number, signal?: AbortSignal): Promise<Buf> {
    const response = await this.#fetch(`/api/blobs/${blob}/${part}`, {
      headers: { authorization: `Bearer ${this.#freshToken()}` },
      signal,
    })
    if (response.status === 404) throw new ServerError('not_found')
    if (!response.ok) throw new Offline(`download ${response.status}`)
    return new Uint8Array(await response.arrayBuffer())
  }

  // ─── Live connection ───────────────────────────────────────────────────────

  connect() {
    this.#wanted = true
    this.#attempt = 0
    this.#open()
  }

  disconnect() {
    this.#wanted = false
    clearTimeout(this.#timer)
    this.#socket?.close()
    this.#drop()
  }

  /** Called when the app returns to the foreground or the network changes. */
  nudge() {
    if (!this.#wanted) return
    if (this.#ready) return void this.#probe()
    this.#attempt = 0
    this.#open()
  }

  /** A connection can be dead without anyone telling us, typically after a phone was asleep. */
  async #probe() {
    const socket = this.#socket
    const silent = setTimeout(() => {
      if (this.#socket !== socket) return
      this.#lose(socket!)
      socket!.close()
    }, 4000)
    await this.call('config', {}).catch(() => {})
    clearTimeout(silent)
  }

  #open() {
    clearTimeout(this.#timer)
    if (this.#socket && this.#socket.readyState <= WebSocket.OPEN) return
    this.onStatus('connecting')
    const socket = new WebSocket(`${this.origin.replace(/^http/, 'ws')}/api/ws`)
    this.#socket = socket
    socket.onopen = async () => {
      try {
        await this.#viaSocket('auth', { token: this.#freshToken() })
      } catch (error) {
        if (error instanceof ServerError && error.code === 'unauthorized')
          this.onPush({ ev: 'revoked' })
        return socket.close()
      }
      this.#ready = true
      this.#attempt = 0
      this.onStatus('online')
      this.onReady()
    }
    socket.onmessage = ({ data }) => this.#receive(JSON.parse(data))
    socket.onclose = () => this.#lose(socket)
  }

  #lose(socket: WebSocket) {
    if (this.#socket !== socket) return
    this.#drop()
    if (!this.#wanted) return
    this.onStatus(this.#attempt > 1 || !navigator.onLine ? 'offline' : 'connecting')
    const delay = Math.min(30_000, 500 * 2 ** this.#attempt++) * (0.7 + Math.random() * 0.6)
    this.#timer = setTimeout(() => this.#open(), delay)
  }

  #drop() {
    this.#ready = false
    this.#socket = null
    for (const waiting of this.#waiting.values()) waiting.reject(new Offline('connection lost'))
    this.#waiting.clear()
  }

  #receive(message: ServerPush | { re: number; ok: boolean; result?: unknown; error?: ErrorCode }) {
    if ('ev' in message) return this.onPush(message)
    const waiting = this.#waiting.get(message.re)
    this.#waiting.delete(message.re)
    if (message.ok) waiting?.resolve(message.result)
    else waiting?.reject(new ServerError(message.error ?? 'internal', waiting.op))
  }
}

export type { GroupEvent }
