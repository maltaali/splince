/** Runs real engines against a real server; only IndexedDB is an in-memory stand-in. */
import 'fake-indexeddb/auto'
import { type ChildProcess, spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Database, Vessel } from '../src/core/db.ts'
import { type Alert } from '../src/core/model.ts'
import { Engine, type EphemeralEvent } from '../src/core/engine.ts'
import { createSecrets, identityOf, newPhrase } from '../src/core/identity.ts'
import { initSync } from '../src/core/mls/pkg/mls.js'
import { Network } from '../src/core/net.ts'
import { random } from '../src/core/bytes.ts'

initSync({ module: readFileSync(new URL('../src/core/mls/pkg/mls_bg.wasm', import.meta.url)) })

/** With open registration one address could not make as many accounts as the tests need. */
export const INVITE = 'test'

export async function startServer(env: Record<string, string> = {}) {
  const data = mkdtempSync(join(tmpdir(), 'splince-'))
  const port = 20_000 + Math.floor(Math.random() * 20_000)
  const origin = `http://127.0.0.1:${port}`
  const child: ChildProcess = spawn(
    process.execPath, [new URL('../../server/src/main.ts', import.meta.url).pathname],
    { env: { ...process.env, PORT: `${port}`, DATA_DIR: data, PUBLIC_URL: origin, REGISTRATION: 'invite', INVITE_CODE: INVITE, ...env }, stdio: ['ignore', 'ignore', 'inherit'] },
  )
  for (let i = 0; ; i++) {
    if (await fetch(`${origin}/api/health`).then((r) => r.ok, () => false)) break
    if (i > 100) throw new Error('server did not start')
    await sleep(50)
  }
  return {
    origin, data,
    stop: async () => {
      child.kill()
      await new Promise((resolve) => child.once('exit', resolve))
      rmSync(data, { recursive: true, force: true })
    },
  }
}

export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** Waits until `probe` returns something truthy. */
export async function until<T>(probe: () => Promise<T> | T, what = 'condition', timeout = 5000) {
  const deadline = Date.now() + timeout
  for (;;) {
    const value = await probe()
    if (value) return value
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`)
    await sleep(25)
  }
}

let counter = 0

export class Client {
  engine!: Engine
  net!: Network
  db!: Database
  alerts: Alert[] = []
  ephemeral: EphemeralEvent[] = []

  static async create(origin: string, phrase = newPhrase(), name = 'Someone') {
    const client = new Client()
    client.phrase = phrase
    const secrets = createSecrets(phrase)
    client.net = new Network(origin)
    client.net.authenticate(secrets)
    const { created } = await client.net.call('register', { identity: identityOf(secrets), invite: INVITE })
    const vessel = await Vessel.open(`test-${counter++}`)
    client.db = await Database.open(vessel.db, random(32))
    client.engine = new Engine(secrets, client.db, client.net)
    client.engine.onAlerts = (alerts) => client.alerts.push(...alerts)
    client.engine.onEphemeral = (event) => client.ephemeral.push(event)
    client.net.onPush = client.engine.handlePush
    if (created) await client.engine.setProfile({ name, avatar: '' })
    await client.connect()
    return client
  }
  phrase = ''

  get id() {
    return this.engine.me
  }

  async connect() {
    const ready = new Promise<void>((resolve, reject) => {
      this.net.onReady = () => this.engine.online().then(resolve, reject)
    })
    this.net.connect()
    await ready
  }

  texts = async (chat: string) =>
    (await this.db.messages(chat, Infinity, 1000))
      .filter((message) => message.body.t === 'text')
      .map((message) => (message.body as { text: string }).text)

  sees = (chat: string, text: string) =>
    until(async () => (await this.texts(chat)).includes(text), `"${text}"`)

  find = async (chat: string, text: string) =>
    until(
      async () =>
        (await this.db.messages(chat, Infinity, 1000)).find(
          (message) => message.body.t === 'text' && message.body.text === text,
        ),
      `"${text}"`,
    )

  close() {
    this.net.disconnect()
    this.engine.dispose()
  }
}
