import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { WebSocket } from 'ws'
import { LIMITS } from '../../shared/protocol.ts'
import { loadConfig } from '../src/config.ts'
import { addressKey, addressTag } from '../src/limits.ts'
import { Client, b64, errorOf, groupOf, message, random, start } from './harness.ts'

/** `fetch` normalises paths and refuses some headers, this does not. */
function raw(host: string, path: string, headers: Record<string, string> = {}, method = 'GET', body?: Buffer) {
  const [hostname, port] = host.split(':')
  return new Promise<{ status: number; headers: Record<string, unknown>; text: string }>((resolve, reject) => {
    const req = request({ hostname, port, path, headers, method }, (res) => {
      let text = ''
      res.on('data', (chunk) => (text += chunk)).on('end', () => resolve({ status: res.statusCode!, headers: res.headers, text }))
    }).on('error', reject)
    if (body) req.write(body) // Without a length this is sent in chunks.
    req.end()
  })
}

test('files survive a round trip and are readable by whoever knows the id', async (t) => {
  const server = await start(t)
  const [alice, bob] = [await Client.create(server), await Client.create(server)]
  const laptop = await Client.create(server, alice.account)
  const parts = [Buffer.alloc(LIMITS.partBytes + 16, 1), Buffer.from('the end')]
  const { blob, expires } = await alice.call('blob.create', { parts: 2, bytes: parts[0]!.length + parts[1]!.length })
  assert.ok(expires > Date.now() + 29 * 86_400_000)

  assert.equal((await alice.blob('PUT', `${blob}/0`, parts[0])).status, 200)
  assert.equal((await bob.blob('GET', `${blob}/0`)).status, 404) // not complete
  assert.equal((await bob.blob('PUT', `${blob}/1`, parts[1])).status, 403)
  assert.equal((await laptop.blob('PUT', `${blob}/1`, parts[1])).status, 200)
  assert.equal(server.db.get<{ uploader: unknown }>('SELECT uploader FROM blobs')?.uploader, null)

  const response = await bob.blob('GET', `${blob}/0`)
  assert.equal(response.headers.get('content-length'), String(parts[0]!.length))
  assert.equal(response.headers.get('content-type'), 'application/octet-stream')
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff')
  assert.match(response.headers.get('cache-control')!, /private, max-age=\d+, immutable/)
  assert.ok(Buffer.from(await response.arrayBuffer()).equals(parts[0]!))

  await alice.blob('PUT', `${blob}/1`, Buffer.from('changed')) // a finished file is final
  assert.equal(await (await bob.blob('GET', `${blob}/1`)).text(), 'the end')
  assert.equal((await bob.blob('GET', `${blob}/2`)).status, 404)
  assert.equal((await bob.blob('GET', `${blob}/0`, null, 'x')).status, 401)
  rmSync(join(server.dir, 'blobs'), { recursive: true })
  assert.equal((await bob.blob('GET', `${blob}/0`)).status, 404) // restored without files
})

test('uploads respect every limit and leave nothing behind', async (t) => {
  const server = await start(t, { MAX_FILE_MB: '6' }, { registration: 'invite', storageLimitBytes: 8 * 1024 ** 2 })
  const alice = await Client.create(server)
  const create = async (parts: number, bytes: number) => errorOf(await alice.ask('blob.create', { parts, bytes }))
  assert.equal(await create(2, 7 * 1024 ** 2), 'too_large')
  assert.equal(await create(1, 5 * 1024 ** 2), 'bad_request') // cannot fit into one part
  assert.equal(await create(0, 1), 'bad_request')
  assert.equal(await create(2, 5 * 1024 ** 2), 'no error')
  assert.equal(await create(2, 5 * 1024 ** 2), 'full')

  const { blob } = await alice.call('blob.create', { parts: 1, bytes: 100 })
  assert.equal((await alice.blob('PUT', `${blob}/0`, Buffer.alloc(101))).status, 413)
  const oversized = Buffer.alloc(LIMITS.partBytes + 2048)
  assert.notEqual((await alice.blob('PUT', `${blob}/0`, oversized).catch(() => ({ status: 0 }))).status, 200)
  // Chunked, so that the size is not announced. The connection may break before the answer arrives.
  const headers = { ...alice.headers, authorization: `Bearer ${alice.token()}` }
  const chunked = await raw(server.host, `/api/blobs/${blob}/0`, headers, 'PUT', oversized).catch(() => ({ status: 0 }))
  assert.notEqual(chunked.status, 200)
  await alice.events()
  assert.deepEqual(readdirSync(join(server.dir, 'blobs', blob)), [])
  assert.equal((await alice.blob('PUT', `${blob}/0`, Buffer.alloc(100))).status, 200)
  assert.equal(statSync(join(server.dir, 'blobs', blob, '0')).size, 100)
})

test('with open registration, new accounts share half of the space in small portions', async (t) => {
  const MB = 1024 ** 2
  const server = await start(t, {}, { storageLimitBytes: 200 * MB })
  const create = async (client: Client, bytes: number) =>
    errorOf(await client.ask('blob.create', { parts: Math.ceil(bytes / LIMITS.partBytes), bytes }))
  const [regular, fresh, second, third] = [
    await Client.create(server), await Client.create(server), await Client.create(server), await Client.create(server)]
  server.db.run("UPDATE devices SET created_day = date('now', '-5 days') WHERE id = ?", regular.id)

  assert.equal(await create(fresh, MB / 2), 'no error')
  assert.equal(await create(fresh, MB / 2 + 9000), 'rate_limited') // 1 MB: a twentieth, and a tenth of that
  assert.equal(await create(second, 95 * MB), 'no error') // one larger file is fine
  assert.equal(await create(third, 10 * MB), 'full')
  assert.equal(await create(regular, 9 * MB), 'no error')
  assert.equal(await create(regular, 9 * MB), 'rate_limited')
})

test('nothing new is stored once messages or the disk reach their limit', async (t) => {
  const full = await start(t, {}, { registration: 'invite', messageLimitBytes: 1024 ** 2 })
  const [alice, bob] = [await Client.create(full), await Client.create(full)]
  const group = await groupOf(alice, bob)
  const send = async () => errorOf(await alice.ask('group.send', { ...message(group, ''), body: random(200_000) }))
  const results = []
  for (let i = 0; i < 8; i++) results.push(await send())
  assert.equal(results[0], 'no error')
  assert.equal(results.at(-1), 'full')
  // Reading and leaving still work, and delivery makes room again.
  const { events } = await bob.call('sync', {})
  const cursors = { [group]: events.at(-1)!.seq }
  await bob.call('ack', { cursors })
  await alice.call('ack', { cursors })
  assert.equal(await send(), 'no error')

  const crowded = await start(t, {}, { minFreeBytes: Number.MAX_SAFE_INTEGER })
  const late = new Client(crowded)
  assert.equal(errorOf(await late.rpc('register', { identity: late.identity() }, null)), 'full')
})

test('file transfers together stay below the configured speed', async (t) => {
  const server = await start(t, { FILE_RATE_MBIT: '16' })
  const alice = await Client.create(server)
  const data = Buffer.alloc(1024 ** 2, 7)
  const { blob } = await alice.call('blob.create', { parts: 1, bytes: data.length })
  const started = performance.now()
  assert.equal((await alice.blob('PUT', `${blob}/0`, data)).status, 200)
  const copies = await Promise.all([0, 1].map(async () => Buffer.from(await (await alice.blob('GET', `${blob}/0`)).arrayBuffer())))
  assert.ok(copies.every((copy) => copy.equals(data)))
  assert.ok(performance.now() - started > 1200) // 3 MB at 2 MB per second
})

test('blob paths cannot leave their directory', async (t) => {
  const server = await start(t)
  const alice = await Client.create(server)
  const headers = { ...alice.headers, authorization: `Bearer ${alice.token()}` }
  for (const path of ['../vapid.json', '..%2f..%2fvapid.json', `${random()}/0`, `${random()}/../../vapid.json`, `${'.'.repeat(22)}/0`, `${random()}/-1`]) {
    const { status, text } = await raw(server.host, `/api/blobs/${path}`, headers)
    assert.equal(status, 404, path)
    assert.ok(!text.includes('privateKey'))
  }
})

test('old files and abandoned uploads disappear from disk', async (t) => {
  const server = await start(t)
  const alice = await Client.create(server)
  const upload = async (parts: number) => {
    const { blob } = await alice.call('blob.create', { parts, bytes: 10 })
    await alice.blob('PUT', `${blob}/0`, Buffer.from('data'))
    return blob
  }
  const [fresh, old, abandoned] = [await upload(1), await upload(1), await upload(2)]
  server.db.run("UPDATE blobs SET created_day = date('now', '-32 days') WHERE id = ?", old)
  server.db.run("UPDATE blobs SET created_day = date('now', '-2 days') WHERE id = ?", abandoned)
  await server.housekeeping()
  assert.deepEqual(readdirSync(join(server.dir, 'blobs')), [fresh])
})

test('the web app is served with strict headers, caching and a fallback', async (t) => {
  const server = await start(t, { PUBLIC_URL: 'https://chat.example.org', ANDROID_APP_FINGERPRINTS: Array(32).fill('AB').join(':') })
  const web = join(server.dir, 'web')
  mkdirSync(join(web, 'assets'), { recursive: true })
  writeFileSync(join(web, 'index.html'), '<p>app</p>')
  writeFileSync(join(web, '.secret'), 'secret')
  writeFileSync(join(web, 'assets/app-1a2b.js'), 'original')
  writeFileSync(join(web, 'assets/app-1a2b.js.br'), 'compressed')

  const page = await raw(server.host, '/chat/42?x=1')
  assert.equal(page.text, '<p>app</p>')
  assert.equal(page.headers['cache-control'], 'no-cache, no-transform')
  const policy = String(page.headers['content-security-policy'])
  for (const part of ["default-src 'none'", "connect-src 'self' wss://chat.example.org", "frame-ancestors 'none'"]) assert.ok(policy.includes(part), part)
  for (const name of ['strict-transport-security', 'cross-origin-opener-policy', 'permissions-policy']) assert.ok(page.headers[name], name)
  assert.equal((await raw(server.host, '/', { 'if-none-match': String(page.headers.etag) })).status, 304)

  const script = await raw(server.host, '/assets/app-1a2b.js', { 'accept-encoding': 'gzip, br' })
  assert.deepEqual([script.text, script.headers['content-encoding'], script.headers['content-type']], ['compressed', 'br', 'text/javascript; charset=utf-8'])
  assert.match(String(script.headers['cache-control']), /immutable/)
  assert.equal((await raw(server.host, '/assets/app-1a2b.js')).text, 'original')

  for (const path of ['/missing.js', '/../vapid.json', '/%2e%2e/vapid.json', '/..%2fvapid.json', '/.secret', '/%', '/%00.js', '//etc/passwd.txt']) {
    const { text } = await raw(server.host, path)
    assert.ok(['Not found\n', '<p>app</p>'].includes(text), path)
  }
  assert.equal((await raw(server.host, '/', { host: "x; script-src 'unsafe-inline'" })).status, 400)
  const links = JSON.parse((await raw(server.host, '/.well-known/assetlinks.json')).text) as { target: { namespace: string } }[]
  assert.equal(links[0]?.target.namespace, 'android_app')
})

test('behind Cloudflare, plain HTTP is sent to the secure address', async (t) => {
  const server = await start(t, { PUBLIC_URL: 'https://chat.example.org', TRUST_PROXY: 'cloudflare' })
  const visit = (path: string, scheme: string) => raw(server.host, path, { host: 'chat.example.org', 'cf-visitor': `{"scheme":"${scheme}"}` })
  const { status, headers } = await visit('/a?b=1', 'http')
  assert.deepEqual([status, headers.location], [308, 'https://chat.example.org/a?b=1'])
  assert.notEqual((await visit('/', 'https')).status, 308)
  assert.equal((await visit('/api/health', 'http')).status, 200)
})

test('only known origins may use the API from a browser', async (t) => {
  const server = await start(t, { EXTRA_ORIGINS: 'https://dev.example.org' })
  const get = (origin: string) => raw(server.host, '/api/config', { origin })
  for (const origin of [`http://${server.host}`, 'app://splince', 'https://dev.example.org']) {
    const { status, headers } = await get(origin)
    assert.deepEqual([status, headers['access-control-allow-origin']], [200, origin])
  }
  const refused = await get('https://evil.example')
  assert.deepEqual([refused.status, refused.headers['access-control-allow-origin']], [403, undefined])
  const preflight = await raw(server.host, '/api/rpc', { origin: 'app://splince' }, 'OPTIONS')
  assert.deepEqual([preflight.status, preflight.headers['access-control-allow-headers']], [204, 'authorization, content-type'])

  const connect = (origin: string) => {
    const socket = new WebSocket(`ws://${server.host}/api/ws`, { origin })
    return Promise.race([once(socket, 'open').then(() => (socket.terminate(), 'open')), once(socket, 'error').then(String)])
  }
  assert.equal(await connect('app://splince'), 'open')
  assert.match(await connect('https://evil.example').catch(String), /403/)
})

test('malformed requests get an error, not a crash', async (t) => {
  const server = await start(t)
  const alice = await Client.create(server)
  const group = await groupOf(alice)
  const post = (body: string) => raw(server.host, '/api/rpc', { authorization: `Bearer ${alice.token()}` }, 'POST', Buffer.from(body))
  for (const body of ['', '[]', 'null', '{', '{"op":"toString"}', '{"op":["sync"]}', '{"op":"__proto__"}']) assert.equal((await post(body)).status, 400, body)
  const cases: [string, object][] = [
    ['group.send', { group, body: 'not base64!', nonce: random() }],
    ['group.send', { group, body: b64('x'), nonce: 'short' }],
    ['group.send', { group: '../../etc', body: b64('x'), nonce: random() }],
    ['group.send', { ...message(group, 'x'), notify: 'loud' }],
    ['group.commit', { group, after: -1, body: b64('x'), info: b64('x') }],
    ['group.commit', { group, after: 0.5, body: b64('x'), info: b64('x') }],
    ['ack', { cursors: [] }],
    ['ack', { cursors: { [group]: '1' } }],
    ['sync', { known: 'all' }],
    ['active', {}],
  ]
  for (const [op, params] of cases) assert.equal(errorOf(await alice.ask(op, params)), 'bad_request', op)
  assert.equal((await raw(server.host, '/api/rpc', {}, 'POST', Buffer.alloc(70_000, 'x'))).status, 413)
  assert.equal((await raw(server.host, '/api/nothing')).status, 404)

  const socket = await new Client(server).open()
  socket.socket!.send('nonsense')
  assert.equal((await once(socket.socket!, 'close'))[0], 1008)
  assert.equal((await alice.call('config', {})).protocol, 1)
})

test('public operations are limited per address', async (t) => {
  const server = await start(t)
  const visitor = new Client(server)
  const codes = new Set<string>()
  for (let i = 0; i < 140; i++) codes.add(errorOf(await visitor.rpc('config', {}, null)))
  assert.deepEqual([...codes], ['no error', 'rate_limited'])
  assert.equal(errorOf(await new Client(server).rpc('config', {}, null)), 'no error')

  assert.equal(addressKey('::ffff:192.0.2.1'), '192.0.2.1')
  assert.equal(addressKey('2001:db8:1:2:3:4:5:6'), addressKey('2001:db8:1:2::9'))
  assert.notEqual(addressKey('2001:db8:1:2::9'), addressKey('2001:db8:1:3::9'))
})

test('configuration mistakes are all reported at once', () => {
  assert.throws(
    () => loadConfig({ PORT: 'x', REGISTRATION: 'invite', TURN_URLS: 'turn:a', PUBLIC_URL: 'chat.example.org' }),
    /PUBLIC_URL[^]*INVITE_CODE[^]*TURN_SECRET[^]*PORT/)
  assert.equal(loadConfig({ PORT: '' }).port, 8080)
})

test('the command line starts, backs up while running and stops cleanly', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'splince-cli-'))
  t.after(() => rmSync(dir, { recursive: true }))
  const main = join(import.meta.dirname, '../src/main.ts')
  const env = { ...process.env, PORT: '0', HOST: '127.0.0.1', DATA_DIR: join(dir, 'data') }
  const child = spawn(process.execPath, [main], { env })
  const [line] = await once(child.stdout, 'data') as [Buffer]
  const port = /:(\d+)/.exec(line.toString())![1]
  const socket = new WebSocket(`ws://127.0.0.1:${port}/api/ws`)
  await once(socket, 'open')

  const file = join(dir, 'backup.db')
  execFileSync(process.execPath, [main, 'backup', file], { env })
  const copy = new DatabaseSync(file, { readOnly: true })
  assert.deepEqual({ ...copy.prepare('SELECT count(*) AS n FROM accounts').get() }, { n: 0 })
  copy.close()
  assert.equal(statSync(file).mode & 0o777, 0o600)
  assert.equal(statSync(join(dir, 'data/vapid.json')).mode & 0o777, 0o600)

  child.kill('SIGTERM')
  assert.equal((await once(socket, 'close'))[0], 1001)
  assert.equal((await once(child, 'exit'))[0], 0)
})

test('addresses are only remembered in a form that cannot be read', () => {
  assert.equal(addressTag('2001:db8::1'), addressTag('2001:db8::2'))
  assert.notEqual(addressTag('10.0.0.1'), addressTag('10.0.0.2'))
  assert.match(addressTag('10.0.0.1'), /^[\w-]{22}$/)
})
