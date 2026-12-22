/** Mentions, forwarding, view-once files, who may write, and what others see of a profile. */
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { b64, random, randomId, utf8 } from '../src/core/bytes.ts'
import { readContent } from '../src/core/content.ts'
import type { FileRef, Message } from '../src/core/model.ts'
import { mentionsIn, splitMentions, typedMention } from '../src/lib/mentions.ts'
import { Client, sleep, startServer, until } from './harness.ts'

let server: Awaited<ReturnType<typeof startServer>>
const clients: Client[] = []
const person = async (name: string, phrase?: string) => {
  const client = await Client.create(server.origin, phrase, name)
  clients.push(client)
  return client
}
before(async () => void (server = await startServer()))
after(async () => {
  clients.forEach((client) => client.close())
  await server.stop()
})
const read = (value: unknown) => readContent(utf8(JSON.stringify(value)))
const photo = (): FileRef => ({
  blob: b64(random(16)), key: b64(random(32)), parts: 1, size: 5, name: 'photo.webp', mime: 'image/webp', expires: Date.now() + 1e9,
})
const [A, B, C] = ['A', 'B', 'C'].map((letter) => letter.repeat(25)) as [string, string, string]

test('names behind an @ are found, and only those', () => {
  const people = [
    { account: A, label: '@Ada' }, { account: B, label: '@Ada Lovelace' }, { account: C, label: '@Çağrı' },
  ]
  const none = new Set<string>()
  assert.deepEqual(mentionsIn('@Ada Lovelace, look', people, none), { [B]: '@Ada Lovelace' })
  assert.deepEqual(mentionsIn('hi @Ada and @Çağrı.', people, none), { [A]: '@Ada', [C]: '@Çağrı' })
  assert.equal(mentionsIn('mail me@Ada or @Adalar', people, none), undefined)
  const twins = [{ account: A, label: '@Can' }, { account: B, label: '@Can' }]
  assert.deepEqual(mentionsIn('@Can?', twins, new Set([B])), { [B]: '@Can' })
  assert.deepEqual(Object.keys(mentionsIn('@Can?', twins, none)!), [A, B])
  assert.deepEqual(splitMentions('hi @Ada!', { [A]: '@Ada' }), [{ text: 'hi ' }, { text: '@Ada', mention: true }, { text: '!' }])
  assert.equal(typedMention('hey @Ad', 7), 'Ad')
  assert.equal(typedMention('hey @', 5), '')
  assert.equal(typedMention('me@x', 4), null)
})

test('new content is checked like any other', () => {
  const id = randomId()
  const file = photo()
  assert.deepEqual(read({ t: 'text', id, text: '', forwarded: 'yes', mentions: { nobody: '@x', [A]: 'no at', [B]: '@B‮' } }), { t: 'text', id, text: '', mentions: { [B]: '@B' } })
  assert.throws(() => read({ t: 'once', id, file: { ...file, mime: 'text/html' } }))
  assert.throws(() => read({ t: 'once', id }))
  assert.ok(!('preview' in (read({ t: 'once', id, file: { ...file, preview: '' } }) as { file: object }).file))
  assert.deepEqual(read({ t: 'profile', name: 'Ada', avatar: '', bio: ` a\nb${'x'.repeat(200)}` }), { t: 'profile', name: 'Ada', avatar: '', bio: `ab${'x'.repeat(76)}` })
  assert.deepEqual(read({ t: 'profile', name: 'Ada', avatar: '', bio: 5 }), { t: 'profile', name: 'Ada', avatar: '' })
})

test('a group set to mentions tells only about mentions and answers', async () => {
  const [ada, ece] = [await person('Ada'), await person('Ece')]
  const chat = await ada.engine.createGroup('Ekip', '', [ece.id])
  await until(async () => ece.db.chat(chat), 'invitation')
  await ece.engine.acceptRequest(chat)
  await ece.engine.setChatPrefs(chat, { mentionsOnly: true })
  const own = await ece.engine.send(chat, { text: 'mine' })
  await ada.sees(chat, 'mine')
  ece.alerts.length = 0
  await ada.engine.send(chat, { text: 'just talking' })
  await ece.sees(chat, 'just talking')
  assert.equal(ece.alerts.length, 0)
  assert.ok(!(await ece.db.chat(chat))!.mentioned)
  const named = await ada.engine.send(chat, { text: '@Ece hi', mentions: { [ece.id]: '@Ece' } })
  await ece.sees(chat, '@Ece hi')
  await ada.engine.send(chat, { text: 'an answer', reply: own })
  await ece.sees(chat, 'an answer')
  assert.deepEqual(ece.alerts.map((alert) => alert.message)[0], named)
  assert.equal(ece.alerts.length, 2)
  assert.ok((await ece.db.chat(chat))!.mentioned)
  await ece.engine.markRead(chat)
  assert.ok(!(await ece.db.chat(chat))!.mentioned)
  await ada.engine.edit(named, 'never mind')
  await until(async () => (await ece.db.message(named))!.edited, 'edit')
  assert.equal((await ece.db.message(named))!.mentions, undefined)
})

test('forwarding says that a message was passed on, and nothing more', async () => {
  const [ada, ece] = [await person('Ada'), await person('Ece')]
  await ada.engine.send(await ada.engine.startDirect(ece.id), { text: 'passed on', forwarded: true })
  const message = await ece.find(`d:${ada.id}`, 'passed on')
  assert.equal(message.forwarded, true)
  assert.equal(message.sender, ada.id)
})

test('a view-once file can be opened a single time, on one device', async () => {
  const ada = await person('Ada')
  const ece = await person('Ece')
  const chat = await ada.engine.startDirect(ece.id)
  const back = `d:${ada.id}`
  await ada.engine.send(chat, { text: 'hello' })
  await ece.sees(back, 'hello')
  await ece.engine.acceptRequest(back)
  const phone = await person('Ece', ece.phrase)
  await until(async () => (await phone.db.chat(back))?.groups.length, 'second device')
  const id = await ada.engine.send(chat, { text: '', once: photo() })
  const body = async (client: Client) => (await client.db.message(id))?.body as Extract<Message['body'], { t: 'once' }> | undefined
  await until(async () => (await body(ece))?.file && (await body(phone))?.file, 'arrival')
  await until(async () => (await body(ada))!.file === null, 'the sender to let go of it')
  assert.equal(await ada.engine.markOpened(id), false)
  assert.equal(await ece.engine.markOpened(id), true)
  assert.equal(await ece.engine.markOpened(id), false, 'a second time')
  await until(async () => (await body(phone))!.file === null, 'the other device to let go of it')
  await until(async () => (await body(ada))!.opened.includes(ece.id), 'the receipt')

  // A backup made before opening must not bring it back either.
  const second = await ada.engine.send(chat, { text: '', once: photo() })
  await until(async () => ece.db.message(second), 'second file')
  const backup = await ece.engine.exportBackup()
  const restored = await person('Ece', ece.phrase)
  await restored.engine.importBackup(backup)
  const copy = await until(async () => restored.db.message(second), 'restored message')
  assert.equal((copy.body as { file: unknown }).file, null)

  await ada.engine.remove([second], true)
  await until(async () => (await ece.db.message(second))!.body.t === 'deleted', 'deletion')
})

test('who may write is decided on the device', async () => {
  const [ada, ece, eve] = [await person('Ada'), await person('Ece'), await person('Eve')]
  const group = await ece.engine.createGroup('Ekip', '', [ada.id])
  await until(async () => ada.db.chat(group), 'invitation')
  await ada.engine.acceptRequest(group)

  await ada.engine.setPreferences({ reach: 'groups' })
  await eve.engine.send(await eve.engine.startDirect(ada.id), { text: 'spam' })
  await eve.engine.createGroup('Spam', '', [ada.id])
  await ece.engine.send(await ece.engine.startDirect(ada.id), { text: 'we share a group' })
  await until(async () => (await ada.db.chat(`d:${ece.id}`))?.state === 'request', 'request from the group')
  await sleep(400)
  assert.equal(await ada.db.chat(`d:${eve.id}`), undefined)
  assert.equal((await ada.db.chats()).filter((chat) => chat.kind === 'group').length, 1)

  // Writing first opens the way.
  await ada.engine.setPreferences({ reach: 'contacts' })
  const can = await person('Can')
  await can.engine.send(await can.engine.startDirect(ada.id), { text: 'too early' })
  await sleep(400)
  assert.equal(await ada.db.chat(`d:${can.id}`), undefined)
  await ada.engine.send(await ada.engine.startDirect(can.id), { text: 'I write first' })
  await can.sees(`d:${ada.id}`, 'I write first')
  await can.engine.send(`d:${ada.id}`, { text: 'now it works' })
  await ada.sees(`d:${can.id}`, 'now it works')
})

test('nobody sees a profile before they are accepted, and the server never does', async () => {
  const [ada, ece, eve] = [await person('Ada'), await person('Ece'), await person('Eve')]
  const avatar = b64(utf8('not checked on our own side'))
  await ada.engine.setProfile({ name: 'Ada Secret', avatar, bio: 'Reads at night' })
  const chat = `d:${ada.id}`
  await eve.engine.send(await eve.engine.startDirect(ada.id), { text: 'who are you' })
  await until(async () => (await ada.db.chat(`d:${eve.id}`))?.state === 'request', 'request')
  // The other way round too: changing the profile while a request waits must not send it there.
  await ada.engine.setProfile({ name: 'Ada Secret', avatar, bio: 'Still reads' })
  // Nor does anything else while Ada talks to somebody else.
  await ada.engine.send(await ada.engine.startDirect(ece.id), { text: 'hello' })
  await ece.sees(chat, 'hello')
  assert.equal((await ece.engine.profiles())[ada.id]?.bio, 'Still reads')
  await sleep(800)
  assert.equal((await eve.engine.profiles())[ada.id], undefined)
  assert.ok(Object.values((await eve.db.chat(chat))!.marks).every((marks) => !marks[ada.id]), 'not even that it arrived')

  await ada.engine.acceptRequest(`d:${eve.id}`)
  await until(async () => (await eve.engine.profiles())[ada.id]?.bio === 'Still reads', 'the profile once accepted')
})

test('a deleted chat goes from all our devices, and later messages stay', async () => {
  const [ada, ece] = [await person('Ada'), await person('Ece')]
  const chat = await ada.engine.startDirect(ece.id)
  const back = `d:${ada.id}`
  await ada.engine.send(chat, { text: 'old' })
  await ece.sees(back, 'old')
  await ece.engine.acceptRequest(back)
  const group = await ada.engine.createGroup('Ekip', '', [ece.id])
  await until(async () => ece.db.chat(group), 'invitation')
  await ece.engine.acceptRequest(group)
  const phone = await person('Ece', ece.phrase)
  await until(async () => (await phone.db.chat(back))?.groups.length && (await phone.db.chat(group))?.groups.length, 'second device')
  await ada.engine.send(chat, { text: 'on both' })
  await ada.engine.send(group, { text: 'group talk' })
  await Promise.all([ece.sees(back, 'on both'), phone.sees(back, 'on both'), phone.sees(group, 'group talk'), ece.sees(group, 'group talk')])

  await ece.engine.deleteChat(back, false)
  await until(async () => !(await phone.texts(back)).length, 'deletion on the phone')
  assert.equal((await phone.db.chat(back))!.last, null)
  await ada.engine.send(chat, { text: 'new' })
  await Promise.all([ece.sees(back, 'new'), phone.sees(back, 'new')])
  assert.deepEqual(await phone.texts(back), ['new'])
  assert.ok((await ada.texts(chat)).includes('old'), 'the other person keeps their copy')

  // A device that was off learns of it later, and does not lose what came after.
  phone.close()
  await ece.engine.deleteChat(group, true)
  await ece.engine.deleteChat(back, false)
  await ada.engine.send(chat, { text: 'after' })
  await ece.sees(back, 'after')
  await until(async () => !(await ece.engine.vault()).data.dirty, 'vault')
  await phone.connect()
  await until(async () => !(await phone.db.chat(group)), 'the group to go')
  await until(async () => (await phone.texts(back)).join() === 'after', 'only what is new')
})
