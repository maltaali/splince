import assert from 'node:assert/strict'
import { after, before, test, type TestContext } from 'node:test'
import { download, upload } from '../src/core/files.ts'
import { Client, sleep, startServer, until } from './harness.ts'

let server: Awaited<ReturnType<typeof startServer>>
const clients: Client[] = []
const person = async (name: string, phrase?: string) => {
  const client = await Client.create(server.origin, phrase, name)
  clients.push(client)
  return client
}

before(async () => (server = await startServer()))
after(async () => {
  clients.forEach((client) => client.close())
  await server.stop()
})

/** The server limits registrations per address, so not all tests can share one. */
async function ownServer(context: TestContext) {
  const server = await startServer()
    const person = async (name: string) => {
    const client = await Client.create(server.origin, undefined, name)
    context.after(() => client.close())
    return client
  }
  context.after(server.stop)
  return { server, person }
}

test('strangers write as a request; accepting reveals receipts and profile', async () => {
  const [ada, ece] = [await person('Ada'), await person('Ece')]
  const chat = await ada.engine.startDirect(ece.id)
  await ada.engine.send(chat, { text: 'merhaba' })
  const back = `d:${ada.id}`
  await ece.sees(back, 'merhaba')
  const request = (await ece.db.chat(back))!
  assert.equal(request.state, 'request')
  assert.equal(request.unread, 1)
  assert.equal((await ece.engine.profiles())[ada.id].name, 'Ada')
  assert.deepEqual(ece.alerts.map((alert) => alert.kind), ['request'])

  await sleep(900)
  assert.equal((await ada.engine.profiles())[ece.id], undefined)
  assert.deepEqual((await ada.db.chat(chat))!.marks, {})

  await ece.engine.acceptRequest(back)
  await until(async () => (await ada.engine.profiles())[ece.id]?.name === 'Ece', 'profile')
  await ece.engine.markRead(back)
  const message = await ada.find(chat, 'merhaba')
  await until(async () => {
    const marks = (await ada.db.chat(chat))!.marks[message.group!]?.[ece.id]
    return marks && marks.d >= message.seq! && marks.r >= message.seq!
  }, 'read receipt')
})

test('reply, edit, react and delete reach the other side; forgeries do not', async () => {
  const [ada, ece] = [await person('Ada'), await person('Ece')]
  const chat = await ada.engine.startDirect(ece.id)
  const back = `d:${ada.id}`
  const first = await ada.engine.send(chat, { text: 'bir' })
  await ece.sees(back, 'bir')
  await ece.engine.send(back, { text: 'iki', reply: first })
  assert.equal((await ada.find(chat, 'iki')).reply, first)

  await ada.engine.edit(first, 'bir!')
  await ece.sees(back, 'bir!')
  await ece.engine.react(first, '❤️')
  await until(async () => (await ada.db.message(first))!.reactions['❤️']?.[0] === ece.id, 'reaction')

  // Ece edits and deletes Ada's message locally and broadcasts it: Ada must ignore both.
  await ece.engine.remove([first], true)
  await ece.engine.send(back, { text: 'fence' })
  await ada.sees(chat, 'fence')
  assert.equal((await ada.db.message(first))!.body.t, 'text')

  await ada.engine.remove([first], true)
  const own = await ada.engine.send(chat, { text: 'secret' })
  await ece.sees(back, 'secret')
  await ada.engine.remove([own], true)
  await until(async () => (await ece.db.message(own))!.body.t === 'deleted', 'deletion')
})

test('both write first at the same moment and still share one chat', async () => {
  const [ada, ece] = [await person('Ada'), await person('Ece')]
  const [a, b] = [await ada.engine.startDirect(ece.id), await ece.engine.startDirect(ada.id)]
  await Promise.all([ada.engine.send(a, { text: 'from ada' }), ece.engine.send(b, { text: 'from ece' })])
  await Promise.all([ada.sees(a, 'from ece'), ece.sees(b, 'from ada')])
  for (let i = 0; i < 5; i++) {
    await ada.engine.send(a, { text: `a${i}` })
    await ece.engine.send(b, { text: `b${i}` })
  }
  await Promise.all([ada.sees(a, 'b4'), ece.sees(b, 'a4')])
  assert.equal((await ada.texts(a)).length, 12)
  assert.equal((await ece.texts(b)).length, 12)
})

test('groups: members, admins, settings, concurrent changes, removal and leaving', async () => {
  const [ada, ece, mert, deniz] = await Promise.all(['Ada', 'Ece', 'Mert', 'Deniz'].map((n) => person(n)))
  const chat = await ada.engine.createGroup('Ekip', '', [ece.id, mert.id])
  for (const client of [ece, mert]) {
    await until(async () => (await client.db.chat(chat))?.state === 'request', 'invitation')
    await client.engine.acceptRequest(chat)
  }
  await ece.engine.send(chat, { text: 'selam' })
  await Promise.all([ada.sees(chat, 'selam'), mert.sees(chat, 'selam')])
  await assert.rejects(ece.engine.removePerson(chat, mert.id), { reason: 'not_allowed' })

  await mert.engine.send(chat, { text: 'still here' })
  await ada.sees(chat, 'still here')

  await Promise.all([
    ada.engine.updateGroup(chat, { name: 'Yeni ad' }),
    ada.engine.addPeople(chat, [deniz.id]),
  ])
  await until(async () => (await mert.db.chat(chat))?.name === 'Yeni ad', 'rename')
  await until(async () => (await mert.db.chat(chat))?.accounts.includes(deniz.id), 'new member')
  await until(async () => (await deniz.db.chat(chat))?.name === 'Yeni ad', 'invitation for Deniz')
  await deniz.engine.acceptRequest(chat)
  await deniz.engine.send(chat, { text: 'ben geldim' })
  await mert.sees(chat, 'ben geldim')
  assert.deepEqual((await deniz.texts(chat)), ['ben geldim'], 'newcomers see no earlier messages')

  await ada.engine.removePerson(chat, mert.id)
  await until(async () => (await mert.db.chat(chat))?.state === 'left', 'removal')
  await ada.engine.send(chat, { text: 'without mert' })
  await deniz.sees(chat, 'without mert')
  assert.ok(!(await mert.texts(chat)).includes('without mert'))

  await deniz.engine.deleteChat(chat, true)
  await until(async () => !(await ada.db.chat(chat))!.accounts.includes(deniz.id), 'leaving')
  await ada.engine.send(chat, { text: 'after' })
})

test('a manipulated client cannot remove people or settings others rely on', async () => {
  const [ada, ece, mert] = [await person('Ada'), await person('Ece'), await person('Mert')]
  const chat = await ada.engine.createGroup('Ekip', '', [ece.id, mert.id])
  await until(async () => ece.db.chat(chat), 'invitation')
  await ece.engine.acceptRequest(chat)
  // Ece makes her own client believe she is an admin. Everyone else has to refuse the commit.
  const forged = (await ece.db.groups()).find((record) => record.chat === chat)!
  const batch = ece.db.batch()
  batch.group({ ...forged, meta: { ...forged.meta, admins: [ece.id] } })
  await ece.db.commit(batch)
  await ece.engine.removePerson(chat, mert.id)
  await sleep(300)
  assert.ok((await ada.db.chat(chat))!.accounts.includes(mert.id))
  await ada.engine.updateGroup(chat, { name: 'Still works' })
  assert.equal((await ada.db.chat(chat))!.name, 'Still works')
})

test('messages written offline are delivered later, in order, exactly once', async () => {
  const [ada, ece] = [await person('Ada'), await person('Ece')]
  const chat = await ada.engine.startDirect(ece.id)
  await ada.engine.send(chat, { text: 'start' })
  await ece.sees(`d:${ada.id}`, 'start')
  ece.net.disconnect()
  for (let i = 0; i < 20; i++) await ada.engine.send(chat, { text: `m${i}` })
  await until(async () => (await ada.db.outbox()).length === 0, 'outbox')
  await ece.connect()
  assert.deepEqual((await ece.texts(`d:${ada.id}`)).slice(1), Array.from({ length: 20 }, (_, i) => `m${i}`))
  assert.equal((await ece.db.chat(`d:${ada.id}`))!.unread, 21)
})

test('a recovered device rejoins everything with the phrase alone; removal locks it out', async () => {
  const [ada, ece] = [await person('Ada'), await person('Ece')]
  const chat = await ada.engine.startDirect(ece.id)
  await ada.engine.send(chat, { text: 'before' })
  await ece.sees(`d:${ada.id}`, 'before')
  await ece.engine.acceptRequest(`d:${ada.id}`)
  const group = await ada.engine.createGroup('Aile', '', [ece.id])
  await until(async () => ece.db.chat(group), 'group')
  await ece.engine.acceptRequest(group)
  await ada.engine.pushVault()

  const second = await person('', ada.phrase)
  assert.equal(second.id, ada.id)
  await until(async () => (await second.db.chat(chat))?.state === 'active', 'direct chat')
  await until(async () => (await second.db.chat(group))?.name === 'Aile', 'group chat')
  assert.equal((await second.engine.vault()).profile.name, 'Ada')
  await second.engine.send(chat, { text: 'from the new device' })
  await Promise.all([
    ece.sees(`d:${ada.id}`, 'from the new device'), ada.sees(chat, 'from the new device'),
  ])
  await ece.engine.send(`d:${ada.id}`, { text: 'to both' })
  await Promise.all([ada.sees(chat, 'to both'), second.sees(chat, 'to both')])

  await second.engine.importBackup(await ada.engine.exportBackup())
  assert.ok((await second.texts(chat)).includes('before'))
  await assert.rejects(ece.engine.importBackup(await ada.engine.exportBackup()))

  await ada.engine.removeDevice(second.engine.secrets.device)
  await ada.engine.send(chat, { text: 'after removal' })
  await ece.sees(`d:${ada.id}`, 'after removal')
  await sleep(300)
  assert.ok(!(await second.texts(chat)).includes('after removal'))
  const record = (await ece.db.groups()).find((entry) => entry.chat === `d:${ada.id}`)!
  assert.equal(record.members.length, 2)
})

test('two copies of one device (tab and service worker) do not corrupt each other', async () => {
  const [ada, ece] = [await person('Ada'), await person('Ece')]
  const { Engine } = await import('../src/core/engine.ts')
  const twin = new Engine(ece.engine.secrets, ece.db, ece.net)
  const chat = await ada.engine.startDirect(ece.id)
  const back = `d:${ada.id}`
  await ada.engine.send(chat, { text: 'hi' })
  await ece.sees(back, 'hi')
  for (let i = 0; i < 10; i++) {
    await ada.engine.send(chat, { text: `x${i}` })
    await Promise.all([twin.sync(), ece.engine.sync()])
    await (i % 2 ? twin : ece.engine).send(back, { text: `y${i}` })
  }
  await Promise.all([ada.sees(chat, 'y9'), ece.sees(back, 'x9')])
  assert.equal((await ece.texts(back)).length, 21)
  assert.equal((await ada.texts(chat)).length, 21)
  twin.dispose()
})

test('disappearing messages, blocking, ephemeral frames, files, destruction', async (context) => {
  const { person } = await ownServer(context)
  const [ada, ece] = [await person('Ada'), await person('Ece')]
  const chat = await ada.engine.startDirect(ece.id)
  const back = `d:${ada.id}`
  await ada.engine.send(chat, { text: 'hello' })
  await ece.sees(back, 'hello')
  await ece.engine.acceptRequest(back)

  await ada.engine.setTimer(chat, 1)
  await until(async () => (await ece.db.chat(back))!.timer === 1, 'timer')
  await ada.engine.send(chat, { text: 'poof' })
  await ece.sees(back, 'poof')
  await sleep(1300)
  await Promise.all([ada.engine.sweep(), ece.engine.sweep()])
  assert.ok(!(await ece.texts(back)).includes('poof'))
  assert.ok(!(await ada.texts(chat)).includes('poof'))
  await ada.engine.setTimer(chat, 0)

  const [group] = (await ada.db.chat(chat))!.groups
  await ada.engine.sendEphemeral(group, { t: 'typing', on: true })
  const event = await until(() => ece.ephemeral[0], 'typing')
  assert.equal(event.account, ada.id)

  const data = crypto.getRandomValues(new Uint8Array(65_536))
  const file = new Blob([...Array(80)].map(() => data))
  const reference = await upload(ada.net, file)
  assert.equal(reference.parts, 2)
  const received = await download(ece.net, reference)
  assert.deepEqual(received.slice(-65_536), data)
  const wrong = { ...reference, key: reference.key.replace(/^./, (c) => (c === 'A' ? 'B' : 'A')) }
  await assert.rejects(download(ece.net, wrong))

  await ece.engine.setContact(ada.id, { blocked: true })
  await ada.engine.send(chat, { text: 'are you there' })
  await sleep(500)
  assert.ok(!(await ece.texts(back)).includes('are you there'))
  await ece.engine.setContact(ada.id, { blocked: false })

  await ada.engine.destroy()
  await until(async () => {
    const messages = await ece.db.messages(back)
    return messages.some((m) => m.body.t === 'notice' && m.body.notice.n === 'left')
  }, 'departure')
})

test('the server never sees plaintext', async (context) => {
  const { DatabaseSync } = await import('node:sqlite')
  const { server, person } = await ownServer(context)
  const [ada, ece] = [await person('AdaVisible'), await person('Ece')]
  const chat = await ada.engine.startDirect(ece.id)
  ece.net.disconnect()
  await ada.engine.send(chat, { text: 'NEEDLE-IN-PLAINTEXT' })
  await until(async () => (await ada.db.outbox()).length === 0, 'outbox')
  await ada.engine.pushVault()
  const db = new DatabaseSync(`${server.data}/splince.db`, { readOnly: true })
  const tables = db.prepare("select name from sqlite_master where type = 'table'").all()
  let scanned = 0
  for (const { name } of tables)
    for (const row of db.prepare(`select * from "${name}"`).all())
      for (const value of Object.values(row)) {
        const raw = typeof value === 'string' ? value : value instanceof Uint8Array ? Buffer.from(value).toString('latin1') : ''
        const decoded = typeof value === 'string' && /^[\w-]+$/.test(value) ? Buffer.from(value, 'base64url').toString('latin1') : ''
        for (const needle of ['NEEDLE-IN-PLAINTEXT', 'AdaVisible'])
          assert.ok(!raw.includes(needle) && !decoded.includes(needle), `${needle} found in ${name}`)
        scanned++
      }
  assert.ok(scanned > 20)
})
