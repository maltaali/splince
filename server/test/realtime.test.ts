import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createECDH, createHmac } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:https'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import type { TestContext } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { loadConfig } from '../src/config.ts'
import { iceServers } from '../src/ice.ts'
import { publicLookup } from '../src/push.ts'
import { Client, b64, errorOf, groupOf, message, random, start } from './harness.ts'

test('voice rooms announce who is in them', async (t) => {
  const server = await start(t)
  const [alice, bob, carol] = [await Client.create(server), await Client.create(server), await Client.create(server)]
  const group = await groupOf(alice, bob, carol)
  const elsewhere = await groupOf(alice)

  assert.deepEqual((await alice.call('voice.join', { group })).devices, [])
  assert.deepEqual((await bob.call('voice.join', { group })).devices, [alice.id])
  await carol.next('voice', ({ devices }) => devices.length === 2)
  carol.pushes.length = 0
  assert.equal(errorOf(await alice.rpc('voice.join', { group })), 'bad_request') // needs a live connection

  await alice.call('voice.join', { group: elsewhere }) // one room at a time
  assert.deepEqual((await carol.next('voice')).devices, [bob.id])

  await carol.disconnect()
  carol.pushes.length = 0
  await carol.connect()
  assert.deepEqual((await carol.next('voice')).devices, [bob.id])

  const dave = await Client.create(server)
  await alice.call('group.commit', { group, after: 1, body: b64('c'), info: b64('i'), add: [{ device: dave.id, welcome: b64('w') }] })
  assert.deepEqual((await dave.next('voice')).devices, [bob.id])

  await bob.call('voice.leave', { group })
  assert.deepEqual((await carol.next('voice')).devices, [])
})

test('a voice room holds ten', async (t) => {
  const server = await start(t)
  const members = await Promise.all(Array.from({ length: 11 }, () => Client.create(server)))
  const group = await groupOf(members[0]!, ...members.slice(1))
  const replies = []
  for (const member of members) replies.push(errorOf(await member.ask('voice.join', { group })))
  assert.deepEqual(replies, [...Array(10).fill('no error'), 'full'])
  assert.equal(errorOf(await members[0]!.ask('voice.join', { group })), 'no error') // rejoining a full room
})

test('a lost connection keeps its voice seat for ten seconds', async (t) => {
  const server = await start(t)
  const [alice, bob, carol] = [await Client.create(server), await Client.create(server), await Client.create(server)]
  const group = await groupOf(alice, bob, carol)
  for (const client of [alice, bob]) await client.call('voice.join', { group })
  await carol.next('voice', ({ devices }) => devices.length === 2)
  carol.pushes.length = 0

  await Promise.all([alice.disconnect(), bob.disconnect()])
  const since = Date.now()
  await Promise.all([alice.connect(), bob.connect()])
  await alice.call('voice.join', { group }) // bob is back as well but does not rejoin the call
  assert.deepEqual((await carol.next('voice')).devices, [alice.id])
  assert.ok(Date.now() - since > 9000)
})

test('coturn credentials are time-limited and anonymous', async (t) => {
  const server = await start(t, { TURN_URLS: 'turn:turn.example.org:3478', TURN_SECRET: 'secret' })
  const alice = await Client.create(server)
  const { ice } = await alice.call('voice.join', { group: await groupOf(alice) })
  const relay = ice.find(({ urls }) => urls[0]!.startsWith('turn:'))!
  assert.ok(Number(relay.username) > Date.now() / 1000)
  assert.equal(relay.credential, createHmac('sha1', 'secret').update(relay.username!).digest('base64'))
  assert.equal((await alice.call('config', {})).relay, true)
})

test('Cloudflare relay credentials are fetched, filtered, and optional', async (t) => {
  const config = loadConfig({ CF_TURN_KEY_ID: 'key', CF_TURN_API_TOKEN: 'token' })
  const relay = { urls: ['turn:turn.cloudflare.com:53?transport=udp', 'turn:turn.cloudflare.com:3478?transport=udp'], username: 'u', credential: 'c' }
  const request = t.mock.method(globalThis, 'fetch', async () => Response.json({ iceServers: [{ urls: ['stun:stun.cloudflare.com:53'] }, relay] }, { status: 201 }))
  assert.deepEqual(await iceServers(config), [{ ...relay, urls: [relay.urls[1]] }])
  assert.match(String(request.mock.calls[0]!.arguments[0]), /\/turn\/keys\/key\/credentials\/generate-ice-servers$/)

  t.mock.method(console, 'warn', () => {})
  request.mock.mockImplementation(async () => new Response('', { status: 500 }))
  assert.deepEqual(await iceServers(config), [{ urls: config.stunUrls }])
})

/** A push service on localhost that records what arrives. */
async function pushService(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'splince-push-'))
  const [key, cert] = [join(dir, 'key.pem'), join(dir, 'cert.pem')]
  execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-days', '2',
    '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost', '-keyout', key, '-out', cert], { stdio: 'ignore' })
  const received: { path: string; ttl: number; urgency: string; at: number }[] = []
  const service = createServer({ key: readFileSync(key), cert: readFileSync(cert) }, (req, res) => {
    received.push({ path: req.url!, ttl: Number(req.headers.ttl), urgency: String(req.headers.urgency), at: Date.now() })
    req.resume()
    res.writeHead(req.url === '/gone' ? 410 : 201).end()
  })
  await new Promise<void>((resolve) => service.listen(0, 'localhost', resolve))
  t.after(() => {
    service.closeAllConnections()
    service.close()
    rmSync(dir, { recursive: true })
  })
  const { port } = service.address() as AddressInfo
  const subscription = (path: string) => {
    const ecdh = createECDH('prime256v1')
    return { endpoint: `https://localhost:${port}/${path}`, keys: { p256dh: ecdh.generateKeys('base64url'), auth: random() } }
  }
  return { received, subscription, testPush: { host: 'localhost', ca: readFileSync(cert, 'utf8') } }
}

test('push goes to subscribed, inactive devices of other accounts', async (t) => {
  const { received, subscription, testPush } = await pushService(t)
  const server = await start(t, {}, { testPush })
  const alice = await Client.create(server)
  const [laptop, active, idle, away, muted, gone] = [
    await Client.create(server, alice.account), await Client.create(server), await Client.create(server),
    await Client.create(server), await Client.create(server), await Client.create(server),
  ]
  const names = { alice, laptop, active, idle, away, muted, gone }
  for (const [name, client] of Object.entries(names)) await client.call('push.set', { subscription: subscription(name) })
  const group = await groupOf(alice, laptop, active, idle, away, muted, gone)
  await active.call('active', { active: true })
  await muted.call('group.push', { group, enabled: false })
  await away.call('active', { active: true })
  await away.disconnect()

  await alice.call('group.send', message(group, 'silent'))
  await alice.call('group.send', message(group, 'loud', 'message'))
  await sleep(300)
  assert.deepEqual(received.map(({ path }) => path).sort(), ['/away', '/gone', '/idle'])
  assert.ok(received.every(({ ttl, urgency }) => ttl === 30 * 86_400 && urgency === 'high'))
  assert.equal(server.db.all('SELECT 1 FROM devices WHERE push IS NULL').length, 1) // 410 ends the subscription

  await sleep(1000)
  received.length = 0
  await idle.call('active', { active: true })
  await alice.call('group.send', message(group, 'ring', 'call'))
  await sleep(300)
  assert.deepEqual(received.map(({ path, ttl }) => [path, ttl]), [['/away', 45]])
})

test('bursts of push are thinned out but the last one arrives', async (t) => {
  const { received, subscription, testPush } = await pushService(t)
  const server = await start(t, {}, { testPush })
  const [alice, bob] = [await Client.create(server), await Client.create(server)]
  await bob.call('push.set', { subscription: subscription('bob') })
  const group = await groupOf(alice, bob)
  for (let i = 0; i < 20; i++) await alice.call('group.send', message(group, `${i}`, 'message'))
  await sleep(1400)
  assert.equal(received.length, 2)
  assert.ok(received[1]!.at - received[0]!.at >= 950)

  await sleep(1000)
  received.length = 0
  for (let i = 0; i < 5; i++) await alice.call('group.send', message(group, `${i}`, 'message'))
  await bob.call('active', { active: true }) // looking now, so the trailing push is pointless
  await sleep(1400)
  assert.equal(received.length, 1)
})

test('push endpoints must belong to a known push service', async (t) => {
  const server = await start(t)
  const alice = await Client.create(server)
  const set = async (endpoint: string) => {
    const keys = { p256dh: createECDH('prime256v1').generateKeys('base64url'), auth: random() }
    return errorOf(await alice.ask('push.set', { subscription: { endpoint, keys } }))
  }
  for (const endpoint of [
    'https://fcm.googleapis.com/fcm/send/x', 'https://web.push.apple.com/x',
    'https://updates.push.services.mozilla.com/wpush/v2/x', 'https://db5p.notify.windows.com/w/?token=x',
  ]) assert.equal(await set(endpoint), 'no error', endpoint)
  for (const endpoint of [
    'http://fcm.googleapis.com/x', 'https://localhost/x', 'https://127.0.0.1/x', 'https://[::1]/x', 'https://example.org/x',
    'https://fcm.googleapis.com.example.org/x', 'https://evilpush.apple.com/x', 'https://fcm.googleapis.com:8080/x',
    'https://fcm.googleapis.com@example.org/x', 'https://user:pw@fcm.googleapis.com/x',
  ]) assert.equal(await set(endpoint), 'bad_request', endpoint)
  assert.equal(errorOf(await alice.ask('push.set', { subscription: null })), 'no error')

  const refused = await new Promise((resolve) => publicLookup('localhost', {}, resolve))
  assert.match(String(refused), /private address/)
})
