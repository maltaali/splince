import assert from 'node:assert/strict'
import { test } from 'node:test'
import { LIMITS } from '../../shared/protocol.ts'
import { Client, b64, errorOf, groupOf, message, random, start } from './harness.ts'

test('commits are compare-and-swap; every member sees one gapless order', async (t) => {
  const server = await start(t)
  const members = await Promise.all(Array.from({ length: 5 }, () => Client.create(server)))
  const [owner, ...others] = members as [Client, ...Client[]]
  const group = await groupOf(owner, ...others)

  let accepted = 0
  for (let round = 0, after = 1; round < 10; round++) {
    const replies = await Promise.all(members.flatMap((member, i) => [
      member.ask('group.commit', { group, after, body: b64(`${round}.${i}`), info: b64(`info ${round}.${i}`) }),
      member.ask('group.send', message(group, `m ${round}.${i}`)),
    ]))
    const commits = replies.filter((_, i) => i % 2 === 0)
    assert.deepEqual(commits.map(errorOf).sort(), [...Array(4).fill('conflict'), 'no error'])
    const winner = commits.findIndex((reply) => reply.ok)
    const info = await owner.call('group.info', { group })
    assert.equal(info.info, b64(`info ${round}.${winner}`))
    after = info.lastCommit
    accepted += 6
  }

  const logs = await Promise.all(members.map((member) => member.events()))
  const live = logs[0]!.filter(({ seq }) => seq > 1)
  assert.deepEqual(live.map(({ seq }) => seq), Array.from({ length: accepted }, (_, i) => i + 2))
  for (const log of logs) assert.deepEqual(log.filter(({ seq }) => seq > 1), live)
  assert.deepEqual((await others[0]!.call('sync', {})).events, live) // what sync returns equals what was live
})

test('a refused commit changes nothing', async (t) => {
  const server = await start(t)
  const [alice, bob, carol] = [await Client.create(server), await Client.create(server), await Client.create(server)]
  const group = await groupOf(alice, bob)
  const commit = { group, after: 1, body: b64('c'), info: b64('new') }
  const add = [{ device: carol.id, welcome: b64('w') }]
  assert.equal(errorOf(await alice.ask('group.commit', { ...commit, after: 0, add, remove: [bob.id] })), 'conflict')
  assert.equal(errorOf(await alice.ask('group.commit', { ...commit, add: [...add, { device: '0'.repeat(25), welcome: b64('w') }] })), 'not_found')
  assert.equal(errorOf(await alice.ask('group.commit', { ...commit, remove: [alice.id] })), 'bad_request')
  assert.equal(errorOf(await alice.ask('group.commit', { ...commit, add: [...add, ...add] })), 'bad_request')
  assert.equal(errorOf(await alice.ask('group.create', { group, info: b64('x') })), 'conflict')
  assert.deepEqual(await alice.call('group.info', { group }), { info: b64('info 1'), lastCommit: 1 })
  assert.equal((await carol.call('sync', {})).inbox.length, 0)
  assert.equal((await bob.call('group.send', message(group, 'still here'))).seq, 2)
})

test('sending twice with one nonce appends once', async (t) => {
  const server = await start(t)
  const [alice, bob] = [await Client.create(server), await Client.create(server)]
  const group = await groupOf(alice, bob)
  const params = message(group, 'once')
  const replies = await Promise.all([1, 2, 3].map(() => alice.call('group.send', params)))
  assert.deepEqual(replies[1], replies[0])
  assert.deepEqual(replies[2], replies[0])
  assert.notEqual((await bob.call('group.send', params)).seq, replies[0]!.seq) // the nonce belongs to a device
  assert.equal((await bob.events()).filter(({ kind }) => kind === 'message').length, 2)
  const stored = JSON.stringify(server.db.all('SELECT * FROM receipts')) + JSON.stringify(server.db.all('SELECT * FROM events'))
  assert.ok(!stored.includes(alice.id) && !stored.includes(alice.accountId))
})

test('outsiders cannot read, write or notice anything', async (t) => {
  const server = await start(t)
  const [alice, bob, eve] = [await Client.create(server), await Client.create(server), await Client.create(server)]
  const group = await groupOf(alice, bob)
  const commit = { group, after: 1, body: b64('c'), info: b64('i') }
  const attempts: [string, object][] = [
    ['group.send', message(group, 'x')],
    ['group.commit', commit],
    ['group.commit', { ...commit, add: [{ device: alice.id, welcome: b64('w') }] }],
    ['group.join', commit],
    ['group.info', { group }],
    ['group.push', { group, enabled: true }],
    ['group.ephemeral', { group, body: b64('x') }],
    ['voice.join', { group }],
  ]
  for (const [op, params] of attempts) {
    assert.equal(errorOf(await eve.ask(op, params)), 'forbidden', op)
    assert.equal(errorOf(await eve.ask(op, { ...params, group: random() })), 'forbidden', `${op} on an unknown group`)
  }
  await eve.call('group.leave', { group })
  await eve.call('ack', { cursors: { [group]: 99 } })
  await alice.call('group.send', message(group, 'secret'))
  await alice.call('group.ephemeral', { group, body: b64('typing') })
  await alice.call('group.ephemeral', { group, body: b64('direct'), to: eve.id })
  await alice.call('voice.join', { group })
  assert.equal((await bob.next('ephemeral')).body, b64('typing'))
  const { events, inbox, removed, truncated } = await eve.call('sync', { known: { [group]: 0 } })
  assert.deepEqual({ events, inbox, removed, truncated }, { events: [], inbox: [], removed: [group], truncated: [] })
  assert.deepEqual(eve.pushes, [])
})

test('ephemeral frames reach connected members, or only the one addressed', async (t) => {
  const server = await start(t)
  const [alice, bob, carol] = [await Client.create(server), await Client.create(server), await Client.create(server)]
  const group = await groupOf(alice, bob, carol)
  await alice.call('group.ephemeral', { group, body: b64('all') })
  await alice.call('group.ephemeral', { group, body: b64('bob'), to: bob.id })
  assert.deepEqual(await bob.next('ephemeral'), { ev: 'ephemeral', group, from: alice.id, body: b64('all') })
  assert.equal((await bob.next('ephemeral')).body, b64('bob'))
  await carol.events()
  assert.deepEqual(carol.pushes.flatMap((push) => push.ev === 'ephemeral' ? push.body : []), [b64('all')])
  assert.ok(!alice.pushes.some(({ ev }) => ev === 'ephemeral'))
  assert.equal(errorOf(await alice.ask('group.ephemeral', { group, body: random(64 * 1024 + 1) })), 'too_large')
})

test('a welcome tells where reading starts', async (t) => {
  const server = await start(t)
  const [alice, bob] = [await Client.create(server), await Client.create(server)]
  const group = await groupOf(alice)
  await alice.call('group.send', message(group, 'before bob'))
  const { seq } = await alice.call('group.commit', {
    group, after: 0, body: b64('add bob'), info: b64('i'), add: [{ device: bob.id, welcome: b64('hi bob') }],
  })
  await bob.next('inbox')
  await alice.call('group.send', message(group, 'after bob'))
  const { inbox, events } = await bob.call('sync', {})
  assert.deepEqual(inbox.map(({ id, ts, ...item }) => item), [{ kind: 'welcome', group, seq, body: b64('hi bob') }])
  assert.deepEqual(events.map(({ seq, body }) => ({ seq, body })), [{ seq: seq + 1, body: b64('after bob') }])
  assert.ok(!(await bob.events()).some((event) => event.seq <= seq))
  await alice.call('ack', { inbox: inbox.map(({ id }) => id) }) // not hers
  assert.equal((await bob.call('sync', {})).inbox.length, 1)
  await bob.call('ack', { inbox: inbox.map(({ id }) => id) })
  assert.equal((await bob.call('sync', {})).inbox.length, 0)
})

test('own devices join by external commit, and a member can reset itself the same way', async (t) => {
  const server = await start(t)
  const [alice, bob] = [await Client.create(server), await Client.create(server)]
  const group = await groupOf(alice, bob)
  const laptop = await Client.create(server, alice.account)

  const { info, lastCommit } = await laptop.call('group.info', { group })
  assert.deepEqual([info, lastCommit], [b64('info 1'), 1])
  assert.equal(errorOf(await laptop.ask('group.join', { group, after: 0, body: b64('j'), info: b64('i') })), 'conflict')
  const { seq } = await laptop.call('group.join', { group, after: 1, body: b64('join'), info: b64('i') })
  assert.equal(seq, 2)
  assert.equal((await bob.next('event', ({ event }) => event.seq === 2)).event.body, b64('join'))
  await bob.call('group.send', message(group, 'welcome'))
  assert.deepEqual((await laptop.call('sync', {})).events.map((event) => event.seq), [3])

  await bob.call('group.join', { group, after: 2, body: b64('resync'), info: b64('i') })
  assert.deepEqual((await bob.call('sync', {})).events, [])
  assert.equal(server.db.all('SELECT 1 FROM members').length, 3)
})

test('removed members lose access immediately and learn about it from sync', async (t) => {
  const server = await start(t)
  const [alice, bob] = [await Client.create(server), await Client.create(server)]
  const group = await groupOf(alice, bob)
  await bob.next('inbox')
  await bob.call('voice.join', { group })
  await alice.call('group.commit', { group, after: 1, body: b64('bye'), info: b64('i'), remove: [bob.id] })
  await bob.next('inbox')
  await alice.next('voice', ({ devices }) => devices.length === 0)
  await alice.call('group.send', message(group, 'gone?'))
  assert.equal(errorOf(await bob.ask('group.send', message(group, 'x'))), 'forbidden')
  assert.equal(errorOf(await bob.ask('group.info', { group })), 'forbidden')
  const reply = await bob.call('sync', { known: { [group]: 0 } })
  assert.deepEqual([reply.removed, reply.events, reply.inbox], [[group], [], []])
  assert.ok(!(await bob.events()).some(({ seq }) => seq > 1))
})

test('leaving removes all own devices; the last one out deletes the group', async (t) => {
  const server = await start(t)
  const alice = await Client.create(server)
  const [laptop, bob] = [await Client.create(server, alice.account), await Client.create(server)]
  const group = await groupOf(alice, laptop, bob)
  await alice.call('group.send', message(group, 'x'))
  await laptop.call('group.leave', { group })
  assert.equal(errorOf(await alice.ask('group.send', message(group, 'x'))), 'forbidden')
  await bob.call('group.send', message(group, 'alone'))
  await bob.call('group.leave', { group })
  await bob.call('group.leave', { group })
  for (const table of ['groups', 'members', 'events', 'inbox', 'receipts']) {
    assert.equal(server.db.all(`SELECT 1 FROM ${table}`).length, 0, table)
  }
})

test('sync pages in order and deletes what everyone has read, without reusing numbers', async (t) => {
  const server = await start(t)
  const [alice, bob] = [await Client.create(server), await Client.create(server)]
  const groups = [await groupOf(alice, bob), await groupOf(alice, bob)]
  for (let i = 0; i < 125; i++) for (const group of groups) await alice.call('group.send', message(group, `${i}`))
  const stored = () => server.db.all('SELECT 1 FROM events').length

  const drain = async (client: Client) => {
    const seen: Record<string, number[]> = {}
    let pages = 0
    for (let more = true; more; pages++) {
      const page = await client.call('sync', {})
      assert.ok(page.events.length + page.inbox.length <= LIMITS.syncEvents)
      const cursors: Record<string, number> = {}
      for (const { group, seq } of page.events) {
        (seen[group] ??= []).push(seq)
        cursors[group] = seq
      }
      await client.call('ack', { cursors, inbox: page.inbox.map(({ id }) => id) })
      more = page.more
    }
    return { seen, pages }
  }
  const { seen, pages } = await drain(bob)
  assert.equal(pages, 2)
  for (const group of groups) assert.deepEqual(seen[group], Array.from({ length: 125 }, (_, i) => i + 2))
  assert.equal(stored(), 252) // alice has not acknowledged yet
  await drain(alice)
  assert.equal(stored(), 0)

  const group = groups[0]!
  await alice.call('ack', { cursors: { [group]: 100_000 } }) // beyond the end, and backwards
  await alice.call('ack', { cursors: { [group]: 1 } })
  assert.equal((await bob.call('group.send', message(group, 'next'))).seq, 127)
  assert.deepEqual((await alice.call('sync', {})).events.map(({ seq }) => seq), [127])
})

test('large events make shorter pages', async (t) => {
  const server = await start(t)
  const alice = await Client.create(server)
  const group = await groupOf(alice)
  for (let i = 0; i < 12; i++) await alice.call('group.send', { group, body: random(LIMITS.eventBytes), nonce: random() })
  assert.equal(errorOf(await alice.ask('group.send', { group, body: random(LIMITS.eventBytes + 1), nonce: random() })), 'too_large')
  const first = await alice.call('sync', {})
  assert.ok(first.more && first.events.length > 0 && first.events.length < 12)
})

test('a device that slept past the retention period is told to rejoin', async (t) => {
  const server = await start(t)
  const [alice, bob] = [await Client.create(server), await Client.create(server)]
  const group = await groupOf(alice, bob)
  for (let i = 0; i < 3; i++) await alice.call('group.send', message(group, 'old'))
  server.db.run('UPDATE events SET ts = ts - ?', 31 * 86_400_000)
  server.db.run('UPDATE inbox SET ts = ts - ?', 31 * 86_400_000)
  server.db.run('UPDATE receipts SET ts = ts - ?', 2 * 86_400_000)
  assert.equal((await alice.call('group.send', message(group, 'new'))).seq, 5)
  await server.housekeeping()

  const reply = await bob.call('sync', {})
  assert.deepEqual([reply.truncated, reply.events, reply.inbox], [[group], [], []])
  assert.equal(server.db.all('SELECT 1 FROM receipts').length, 1)
  const { lastCommit } = await bob.call('group.info', { group })
  await bob.call('group.join', { group, after: lastCommit, body: b64('rejoin'), info: b64('i') })
  assert.equal((await alice.call('group.send', message(group, 'hi again'))).seq, 7)
  const caughtUp = await bob.call('sync', {})
  assert.deepEqual([caughtUp.truncated, caughtUp.events.map(({ seq }) => seq)], [[], [7]])
})
