import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { test } from 'node:test'
import { signedStrings } from '../../shared/protocol.ts'
import { Client, Key, b64, errorOf, groupOf, idOf, message, now, ok, random, start } from './harness.ts'

test('registration derives ids, is idempotent and accepts more devices', async (t) => {
  const server = await start(t)
  const first = new Client(server)
  const register = { identity: first.identity() }
  assert.deepEqual(ok(await first.rpc('register', register, null)), { account: first.accountId, device: first.id, created: true })
  assert.deepEqual(ok(await first.rpc('register', register, null)), { account: first.accountId, device: first.id, created: false })

  const second = await Client.create(server, first.account)
  assert.equal(second.accountId, first.accountId)
  const { devices } = await second.call('devices.list', {})
  assert.deepEqual(devices.map(({ device }) => device).sort(), [first.id, second.id].sort())
  assert.deepEqual(devices.find(({ device }) => device === first.id)?.identity, first.identity())

  for (let i = 2; i < 10; i++) await Client.create(server, first.account)
  const eleventh = new Client(server, first.account)
  assert.equal(errorOf(await eleventh.rpc('register', { identity: eleventh.identity() }, null)), 'full')
})

test('forged certificates and malformed keys are refused', async (t) => {
  const server = await start(t)
  const client = new Client(server)
  const identity = client.identity()
  const attempt = async (changes: object) => errorOf(await client.rpc('register', { identity: { ...identity, ...changes } }, null))
  const stranger = new Key()

  assert.equal(await attempt({ certificate: stranger.sign(signedStrings.deviceCertificate(identity.deviceKey)) }), 'unauthorized')
  assert.equal(await attempt({ certificate: client.account.sign(identity.deviceKey) }), 'unauthorized') // no domain separation
  assert.equal(await attempt({ deviceKey: stranger.raw.toString('base64url') }), 'unauthorized')
  assert.equal(await attempt({ accountKey: stranger.raw.toString('base64url') }), 'unauthorized')
  assert.equal(await attempt({ accountKey: `${identity.accountKey}=` }), 'too_large')
  assert.equal(await attempt({ accountKey: identity.accountKey.slice(0, 20) }), 'bad_request')
  assert.equal(await attempt({ certificate: 7 }), 'bad_request')
  // 32 bytes leave two unused bits in the last character. Setting them must not give a second spelling.
  const last = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'.indexOf(identity.deviceKey.at(-1)!)
  const twin = identity.deviceKey.slice(0, -1) + 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'[last | 1]
  assert.equal(await attempt({ deviceKey: twin }), 'bad_request')
  assert.equal(server.db.all('SELECT 1 FROM accounts').length, 0)
})

test('a device key cannot be claimed by a second account', async (t) => {
  const server = await start(t)
  const victim = await Client.create(server)
  const thief = new Key()
  const { deviceKey } = victim.identity()
  const identity = {
    accountKey: thief.raw.toString('base64url'), deviceKey, certificate: thief.sign(signedStrings.deviceCertificate(deviceKey)),
  }
  assert.equal(errorOf(await victim.rpc('register', { identity }, null)), 'forbidden')
})

test('registration modes apply to new accounts only', async (t) => {
  const server = await start(t, { REGISTRATION: 'invite', INVITE_CODE: 'open sesame' })
  const client = new Client(server)
  const identity = client.identity()
  assert.equal(errorOf(await client.rpc('register', { identity }, null)), 'invite_required')
  assert.equal(errorOf(await client.rpc('register', { identity, invite: 'guess' }, null)), 'invite_required')
  assert.ok((await client.rpc('register', { identity, invite: 'open sesame' }, null)).ok)
  await Client.create(server, client.account) // no invite needed

  const closed = await start(t, { REGISTRATION: 'closed' })
  const late = new Client(closed)
  assert.equal(errorOf(await late.rpc('register', { identity: late.identity() }, null)), 'registration_closed')
})

test('tokens are bound to a device, a host and a short time', async (t) => {
  const server = await start(t)
  const client = await Client.create(server)
  const other = await Client.create(server)
  const attempt = async (token: string) => errorOf(await client.rpc('sync', {}, token))

  assert.equal(await attempt(client.token()), 'no error')
  assert.equal(await attempt(client.token(now() + 3600)), 'no error')
  assert.equal(await attempt(client.token(now() - 1)), 'unauthorized')
  assert.equal(await attempt(client.token(now() + 7200)), 'unauthorized')
  assert.equal(await attempt(client.token(now() + 600, 'evil.example')), 'unauthorized')
  assert.equal(await attempt(client.token().replace(client.id, other.id)), 'unauthorized')
  assert.equal(await attempt(client.token().replace(/\.\d+\./, `.${now() + 700}.`)), 'unauthorized')
  assert.equal(await attempt(new Client(server).token()), 'unauthorized') // never registered
  assert.equal(await attempt('nonsense'), 'unauthorized')
  assert.equal(errorOf(await client.rpc('sync', {}, null)), 'unauthorized')

  const socket = await new Client(server).open()
  assert.equal(errorOf(await socket.ask('sync')), 'unauthorized')
  assert.equal(errorOf(await socket.ask('auth', { token: client.token(now() - 1) })), 'unauthorized')
  assert.ok((await socket.ask('auth', { token: client.token() })).ok)
  assert.equal(errorOf(await socket.ask('auth', { token: other.token() })), 'bad_request')
})

test('PUBLIC_URL decides the token host, not the Host header', async (t) => {
  const server = await start(t, { PUBLIC_URL: 'https://chat.example.org' })
  const client = new Client(server)
  ok(await client.rpc('register', { identity: client.identity() }, null))
  assert.equal(errorOf(await client.rpc('sync')), 'unauthorized')
  assert.equal(errorOf(await client.rpc('sync', {}, client.token(now() + 60, 'chat.example.org'))), 'no error')
})

test('a removed device is signed out at once and can never return', async (t) => {
  const server = await start(t)
  const owner = await Client.create(server)
  const lost = await Client.create(server, owner.account)
  const stranger = await Client.create(server)
  const group = await groupOf(owner, lost)

  assert.equal(errorOf(await stranger.ask('devices.remove', { device: lost.id })), 'not_found')
  await owner.call('devices.remove', { device: lost.id })
  await lost.next('revoked')
  if (lost.socket!.readyState !== lost.socket!.CLOSED) await new Promise((resolve) => lost.socket!.once('close', resolve))
  assert.equal(errorOf(await lost.rpc('sync')), 'unauthorized')
  assert.equal(errorOf(await lost.rpc('register', { identity: lost.identity() }, null)), 'forbidden')
  await owner.call('group.send', message(group, 'without you'))
  assert.equal(server.db.all('SELECT 1 FROM members').length, 1)
})

test('a device can remove itself and still gets the reply', async (t) => {
  const server = await start(t)
  const client = await Client.create(server)
  assert.ok((await client.ask('devices.remove', { device: client.id })).ok)
  await client.next('revoked')
})

test('key packages are consumed once, then the last resort is reused', async (t) => {
  const server = await start(t)
  const alice = await Client.create(server)
  const phone = await Client.create(server)
  const laptop = await Client.create(server, phone.account)
  await Client.create(server, phone.account) // a device without packages is skipped

  assert.deepEqual(await phone.call('keys.upload', { packages: [b64('p1'), b64('p2')], lastResort: b64('p-last') }), { count: 2 })
  await laptop.call('keys.upload', { packages: [b64('l1')] })
  const claim = async (exclude?: string[]) => {
    const { devices } = await alice.call('keys.claim', { account: phone.accountId, ...(exclude && { exclude }) })
    return Object.fromEntries(devices.map(({ device, keyPackage }) => [device, Buffer.from(keyPackage, 'base64url').toString()]))
  }
  assert.deepEqual(await claim(), { [phone.id]: 'p1', [laptop.id]: 'l1' })
  assert.deepEqual(await claim([laptop.id]), { [phone.id]: 'p2' })
  assert.deepEqual(await claim(), { [phone.id]: 'p-last' })
  assert.deepEqual(await claim(), { [phone.id]: 'p-last' })
  assert.equal((await phone.call('sync', {})).keyPackages, 0)
  assert.equal(errorOf(await alice.ask('keys.claim', { account: idOf('account', new Key().raw) })), 'not_found')

  const many = Array.from({ length: 60 }, (_, i) => b64(`batch ${i}`))
  await phone.call('keys.upload', { packages: many })
  assert.deepEqual(await phone.call('keys.upload', { packages: many }), { count: 100 })
})

test('draining the key packages of one person is rate limited', async (t) => {
  const server = await start(t)
  const mallory = await Client.create(server)
  const victim = await Client.create(server)
  const outcomes: string[] = []
  for (let i = 0; i < 12; i++) outcomes.push(errorOf(await mallory.ask('keys.claim', { account: victim.accountId })))
  assert.equal(outcomes[0], 'no error')
  assert.equal(outcomes.at(-1), 'rate_limited')
})

test('the vault is compare-and-swap and announced to other own devices', async (t) => {
  const server = await start(t)
  const phone = await Client.create(server)
  const laptop = await Client.create(server, phone.account)
  const stranger = await Client.create(server)

  assert.deepEqual(await phone.call('vault.get', {}), { rev: 0, body: null })
  const attempts = await Promise.all([phone.ask('vault.put', { rev: 0, body: b64('a') }), laptop.ask('vault.put', { rev: 0, body: b64('b') })])
  assert.deepEqual(attempts.map(errorOf).sort(), ['conflict', 'no error'])
  assert.deepEqual(await phone.call('vault.put', { rev: 1, body: b64('second') }), { rev: 2 })
  assert.equal((await laptop.next('vault', ({ rev }) => rev === 2)).rev, 2)
  assert.deepEqual(await laptop.call('vault.get', {}), { rev: 2, body: b64('second') })
  assert.equal((await laptop.call('sync', {})).vaultRev, 2)
  assert.equal(errorOf(await phone.ask('vault.put', { rev: 7, body: b64('x') })), 'conflict')
  assert.deepEqual(await stranger.call('vault.get', {}), { rev: 0, body: null })
})

test('a link mailbox is read once', async (t) => {
  const server = await start(t)
  const phone = await Client.create(server)
  const mailbox = random()
  await phone.call('link.put', { mailbox, body: b64('package') })
  assert.equal(errorOf(await phone.ask('link.put', { mailbox, body: b64('other') })), 'conflict')
  const visitor = new Client(server)
  assert.deepEqual(ok(await visitor.rpc('link.take', { mailbox }, null)), { body: b64('package') })
  assert.deepEqual(ok(await visitor.rpc('link.take', { mailbox }, null)), { body: null })
  assert.equal(errorOf(await phone.ask('link.put', { mailbox: random(), body: random(64 * 1024 + 1) })), 'too_large')
})

test('deleting an account leaves no rows behind', async (t) => {
  const server = await start(t)
  const alice = await Client.create(server)
  const tablet = await Client.create(server, alice.account)
  const bob = await Client.create(server)
  const shared = await groupOf(alice, tablet, bob)
  await groupOf(alice) // alice alone
  await alice.call('keys.upload', { packages: [b64('p')], lastResort: b64('l') })
  await alice.call('vault.put', { rev: 0, body: b64('v') })
  await alice.call('blob.create', { parts: 1, bytes: 10 })
  await alice.call('group.send', message(shared, 'hello'))

  const expires = now() + 60
  const sign = (key: Key, host = server.host) => key.sign(signedStrings.accountDeletion(host, alice.accountId, expires))
  for (const signature of [sign(new Key()), sign(alice.account, 'evil.example'), sign(alice.device)]) {
    assert.equal(errorOf(await alice.ask('account.delete', { expires, signature })), 'unauthorized')
  }
  bob.pushes.length = 0
  await alice.call('account.delete', { expires, signature: sign(alice.account) })
  await alice.next('revoked')
  await tablet.next('revoked')
  assert.equal(errorOf(await tablet.rpc('sync')), 'unauthorized')

  const traces = [alice.accountId, alice.id, tablet.id]
  const tables = server.db.all<{ name: string }>("SELECT name FROM sqlite_schema WHERE type = 'table'").map(({ name }) => name)
  assert.ok(tables.length > 10)
  for (const table of tables) {
    for (const row of server.db.all<object>(`SELECT * FROM ${table}`)) {
      assert.ok(!Object.values(row).some((value) => traces.includes(String(value))), `${table} still knows the account`)
    }
  }
  const count = (table: string) => server.db.all(`SELECT 1 FROM ${table}`).length
  assert.deepEqual(['accounts', 'devices', 'groups', 'members', 'vaults', 'key_packages', 'blobs'].map(count), [1, 1, 1, 1, 0, 0, 0])
  assert.deepEqual(await bob.events(), [])
  await bob.call('group.send', message(shared, 'still works'))
})

test('unused devices expire, and an account survives them as long as its vault', async (t) => {
  const server = await start(t)
  const saver = await Client.create(server)
  const casual = await Client.create(server)
  await saver.call('vault.put', { rev: 0, body: b64('v') })
  await Promise.all([saver.disconnect(), casual.disconnect()])
  const age = (days: number) => {
    const then = new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10)
    server.db.run('UPDATE devices SET seen_day = ?', then)
    server.db.run('UPDATE accounts SET seen_day = ?', then)
  }
  age(179)
  await server.housekeeping()
  assert.equal(server.db.all('SELECT 1 FROM devices').length, 2)
  age(181)
  await server.housekeeping()
  assert.equal(server.db.all('SELECT 1 FROM devices').length, 0)
  assert.deepEqual(server.db.all<{ id: string }>('SELECT id FROM accounts').map(({ id }) => id), [saver.accountId])

  const recovered = await Client.create(server, saver.account) // Expired devices are not banned, and neither is recovery.
  assert.equal((await recovered.call('vault.get', {})).body, b64('v'))
  await recovered.call('devices.remove', { device: recovered.id })
  age(366)
  await server.housekeeping()
  assert.equal(server.db.all('SELECT 1 FROM accounts').length, 0)
})

test('one address or many: open registration has a limit for each', async (t) => {
  const server = await start(t)
  const attempt = async (from: number) => {
    const client = new Client(server)
    client.headers['x-forwarded-for'] = `10.9.${from >> 8}.${from & 255}`
    return errorOf(await client.rpc('register', { identity: client.identity() }, null))
  }
  const same = []
  for (let i = 0; i < 11; i++) same.push(await attempt(0))
  assert.deepEqual(same, [...Array(10).fill('no error'), 'rate_limited'])
  const others = []
  for (let i = 1; i <= 295; i++) others.push(await attempt(i))
  assert.equal(others.filter((error) => error === 'no error').length, 290)
  assert.equal(others.at(-1), 'rate_limited')
})

test('the operator can close an account while the server runs', async (t) => {
  const server = await start(t)
  const [alice, bob] = [await Client.create(server), await Client.create(server)]
  const group = await groupOf(alice, bob)
  const close = (id: string) => spawnSync(process.execPath, [join(import.meta.dirname, '../src/main.ts'), 'close-account', id], {
    env: { DATA_DIR: server.dir }, encoding: 'utf8',
  })
  assert.equal(close(random()).status, 1)
  const spelled = bob.accountId.toLowerCase().replace(/(.{5})/g, '$1 ')
  assert.equal(close(spelled).status, 0)
  await server.housekeeping()
  await bob.next('revoked')
  assert.equal(errorOf(await bob.rpc('sync')), 'unauthorized')
  assert.equal(errorOf(await bob.rpc('register', { identity: bob.identity() }, null)), 'forbidden')
  const laptop = new Client(server, bob.account)
  assert.equal(errorOf(await laptop.rpc('register', { identity: laptop.identity() }, null)), 'forbidden')
  await alice.call('group.send', message(group, 'still here'))
})
