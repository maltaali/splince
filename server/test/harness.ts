import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto'
import type { KeyObject } from 'node:crypto'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { TestContext } from 'node:test'
import { WebSocket } from 'ws'
import { idPrefix, signedStrings } from '../../shared/protocol.ts'
import type { DeviceIdentity, GroupEvent, OpName, Params, Reply, Result, ServerPush } from '../../shared/protocol.ts'
import { loadConfig } from '../src/config.ts'
import type { Config } from '../src/config.ts'
import { startServer } from '../src/server.ts'

export const b64 = (text: string) => Buffer.from(text).toString('base64url')
export const random = (size = 16) => randomBytes(size).toString('base64url')
export const now = () => Math.floor(Date.now() / 1000)

/** Independent of the server's implementation, bit by bit, so that both must agree with the contract. */
export function idOf(kind: 'account' | 'device', key: Buffer): string {
  const digest = createHash('sha256').update(Buffer.concat([Buffer.from(idPrefix[kind]), key])).digest()
  const bits = [...digest].map((byte) => byte.toString(2).padStart(8, '0')).join('').slice(0, 125)
  return bits.match(/.{5}/g)!.map((five) => '0123456789ABCDEFGHJKMNPQRSTVWXYZ'[parseInt(five, 2)]).join('')
}

export class Key {
  readonly private: KeyObject
  readonly raw: Buffer
  constructor() {
    const pair = generateKeyPairSync('ed25519')
    this.private = pair.privateKey
    this.raw = Buffer.from(pair.publicKey.export({ format: 'jwk' }).x!, 'base64url')
  }
  sign(text: string): string {
    return sign(null, Buffer.from(text), this.private).toString('base64url')
  }
}

export type Server = Awaited<ReturnType<typeof start>>

/** A real server on a random port with its own data directory. */
export async function start(t: TestContext, env: Record<string, string> = {}, extra: Partial<Config> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'splince-test-'))
  const config = {
    ...loadConfig({ PORT: '0', HOST: '127.0.0.1', TRUST_PROXY: 'forwarded', DATA_DIR: dir, WEB_DIR: join(dir, 'web'), ...env }),
    ...extra,
  }
  const running = await startServer(config)
  const clients = new Set<Client>()
  t.after(async () => {
    clients.forEach((client) => client.socket?.terminate())
    await running.close()
    rmSync(dir, { recursive: true })
  })
  const host = `127.0.0.1:${running.port}`
  return { ...running, dir, host, url: `http://${host}`, clients }
}

let lastAddress = 0

/** One device. Each has its own address, so that rate limits do not add up across a test. */
export class Client {
  readonly server: Server
  readonly account: Key
  readonly device = new Key()
  readonly accountId: string
  readonly id: string
  readonly headers: Record<string, string>
  readonly pushes: ServerPush[] = []
  socket: WebSocket | null = null
  #nextId = 1
  readonly #waiting = new Map<number, (reply: Reply) => void>()
  #wake: () => void = () => {}

  constructor(server: Server, account = new Key()) {
    this.server = server
    this.account = account
    this.accountId = idOf('account', account.raw)
    this.id = idOf('device', this.device.raw)
    this.headers = { 'x-forwarded-for': `6.6.6.6, 10.0.${++lastAddress >> 8}.${lastAddress & 255}` }
    server.clients.add(this)
  }

  /** Registers, connects and signs in. */
  static async create(server: Server, account?: Key): Promise<Client> {
    const client = new Client(server, account)
    ok(await client.rpc('register', { identity: client.identity() }, null))
    return client.connect()
  }

  identity(): DeviceIdentity {
    const deviceKey = this.device.raw.toString('base64url')
    return {
      accountKey: this.account.raw.toString('base64url'),
      deviceKey,
      certificate: this.account.sign(signedStrings.deviceCertificate(deviceKey)),
    }
  }

  token(expires = now() + 600, host = this.server.host): string {
    return `${this.id}.${expires}.${this.device.sign(signedStrings.token(host, this.id, expires))}`
  }

  async open(): Promise<this> {
    const socket = new WebSocket(`ws://${this.server.host}/api/ws`, { headers: this.headers })
    this.socket = socket
    socket.on('message', (data) => {
      const message = JSON.parse(data.toString()) as Reply | ServerPush
      if ('ev' in message) {
        this.pushes.push(message)
        this.#wake()
      } else {
        this.#waiting.get(message.re)?.(message)
        this.#waiting.delete(message.re)
      }
    })
    await once(socket, 'open')
    return this
  }

  async connect(): Promise<this> {
    await this.open()
    await this.call('auth', { token: this.token() })
    return this
  }

  async disconnect(): Promise<void> {
    this.socket!.close()
    await once(this.socket!, 'close')
  }

  /** The raw reply over the WebSocket. Parameters are unchecked, so tests can send nonsense. */
  ask(op: string, params: object = {}): Promise<Reply> {
    const id = this.#nextId++
    return new Promise((resolve) => {
      this.#waiting.set(id, resolve)
      this.socket!.send(JSON.stringify({ id, op, ...params }))
    })
  }

  async call<O extends OpName>(op: O, params: Params<O>): Promise<Result<O>> {
    return ok(await this.ask(op, params)) as Result<O>
  }

  async rpc(op: string, params: object = {}, token: string | null = this.token()): Promise<Reply> {
    const response = await fetch(`${this.server.url}/api/rpc`, {
      method: 'POST',
      headers: { ...this.headers, ...(token && { authorization: `Bearer ${token}` }) },
      body: JSON.stringify({ op, ...params }),
    })
    return await response.json() as Reply
  }

  /** Waits for the first push that matches, including those that already arrived, and takes it. */
  async next<E extends ServerPush['ev']>(ev: E, match: (push: Extract<ServerPush, { ev: E }>) => boolean = () => true) {
    const deadline = Date.now() + 15_000
    for (;;) {
      const index = this.pushes.findIndex((push) => push.ev === ev && match(push as Extract<ServerPush, { ev: E }>))
      if (index >= 0) return this.pushes.splice(index, 1)[0] as Extract<ServerPush, { ev: E }>
      if (Date.now() > deadline) throw new Error(`No ${ev} push arrived`)
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 500)
        this.#wake = () => { clearTimeout(timer); resolve() }
      })
    }
  }

  /** The events received live so far, after a round trip that flushes what is under way. */
  async events(): Promise<GroupEvent[]> {
    await this.ask('config')
    return this.pushes.flatMap((push) => push.ev === 'event' ? push.event : [])
  }

  blob(method: string, path: string, body?: Buffer | null, token = this.token()) {
    return fetch(`${this.server.url}/api/blobs/${path}`, {
      method, headers: { ...this.headers, authorization: `Bearer ${token}` }, ...(body && { body: new Uint8Array(body) }),
    })
  }
}

export function ok(reply: Reply): Result<OpName> {
  if (!reply.ok) throw new Error(`Server refused: ${reply.error}`)
  return reply.result
}

export const errorOf = (reply: Reply) => reply.ok ? 'no error' : reply.error

/** Creates a group and adds the other clients with one commit. Returns the group and the commit's seq. */
export async function groupOf(owner: Client, ...others: Client[]): Promise<string> {
  const group = random()
  await owner.call('group.create', { group, info: b64('info 0') })
  if (others.length) {
    await owner.call('group.commit', {
      group, after: 0, body: b64('add'), info: b64('info 1'), add: others.map(({ id }) => ({ device: id, welcome: b64(`welcome ${id}`) })),
    })
  }
  return group
}

export const message = (group: string, text: string, notify?: 'message' | 'call') =>
  ({ group, body: b64(text), nonce: random(), ...(notify && { notify }) })
