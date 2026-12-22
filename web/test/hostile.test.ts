/** What a member or stranger with their own software can try. */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { after, before, test } from 'node:test'
import { b64, random, randomId, utf8 } from '../src/core/bytes.ts'
import { imageEdge, readContent } from '../src/core/content.ts'
import { releases, releasesSince } from '../src/lib/releases.ts'
import { withoutMetadata } from '../src/lib/media.ts'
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
const junk = () => b64(random(200))

test('malformed content is refused, and odd details are dropped', () => {
  const file = { blob: randomId(), key: b64(random(32)), parts: 1, size: 5, name: 'a', mime: 'image/png', expires: 1 }
  const id = randomId()
  for (const bad of [
    null, [], 'text', { t: 'other' }, { t: 'text', id }, { t: 'text', id: '../x', text: '' },
    { t: 'files', id, text: '', files: null }, { t: 'files', id, text: '', files: [] },
    { t: 'files', id, text: '', files: [{ ...file, key: 'short' }] },
    { t: 'react', id, emoji: '__proto__' }, { t: 'react', id, emoji: 'constructor' },
    { t: 'marks', delivered: 'x', read: 0 }, { t: 'call', id, state: 'end', seconds: -1 },
  ]) assert.throws(() => read(bad), JSON.stringify(bad))
  assert.deepEqual(read({ t: 'react', id, emoji: '🇹🇷' }), { t: 'react', id, emoji: '🇹🇷' })
  assert.equal((read({ t: 'react', id, emoji: '' }) as { emoji: string }).emoji, '')
  const [kept] = (read({ t: 'files', id, text: '', files: [{ ...file, preview: junk(), width: -4 }] }) as { files: object[] }).files
  assert.deepEqual(kept, file)
})

test('the size of a picture is known before it is drawn', () => {
  assert.equal(imageEdge(readFileSync(new URL('../public/icons/icon-192.png', import.meta.url))), 192)
  // Lossless WebP claiming 16384 × 16384.
  const bomb = Uint8Array.from([...utf8('RIFF'), 0, 0, 0, 0, ...utf8('WEBPVP8L'), 0, 0, 0, 0, 0x2f, 0xff, 0xff, 0xff, 0x0f])
  assert.equal(imageEdge(bomb), 16_384)
  assert.equal(imageEdge(random(40)), Infinity)
})

test('videos lose the place and time they were taken, and nothing moves', async () => {
  const box = (type: string, ...content: Uint8Array[]) => {
    const body = Buffer.concat(content)
    const head = Buffer.alloc(8)
    head.writeUInt32BE(body.length + 8)
    head.write(type, 4)
    return Buffer.concat([head, body])
  }
  const original = Buffer.concat([
    box('ftyp', utf8('isom')),
    box('moov', box('mvhd', Buffer.alloc(100, 7)), box('trak', box('tkhd', Buffer.alloc(80, 7)), box('udta', utf8('+41.0082')))
      , box('udta', utf8('+41.0082+028.9784/')), box('meta', utf8('com.apple.quicktime.location'))),
    box('mdat', utf8('frames')),
  ])
  const clean = Buffer.from(await (await withoutMetadata(new Blob([original]))).arrayBuffer())
  assert.equal(clean.length, original.length)
  assert.equal(clean.indexOf('mdat'), original.indexOf('mdat'))
  assert.ok(clean.includes('frames'))
  assert.ok(!clean.includes('41.0082') && !clean.includes('location') && !clean.includes('udta'))
  const other = Buffer.from('not a video at all')
  assert.deepEqual(Buffer.from(await (await withoutMetadata(new Blob([other]))).arrayBuffer()), other)
})

test('an unreadable invitation from a stranger does not stop anything', async () => {
  const [ada, ece, eve] = [await person('Ada'), await person('Ece'), await person('Eve')]
  const chat = await ada.engine.startDirect(ece.id)
  await ada.engine.send(chat, { text: 'one' })
  await ece.sees(`d:${ada.id}`, 'one')
  for (let i = 0; i < 3; i++) {
    const group = randomId()
    await eve.net.call('group.create', { group, info: junk() })
    await eve.net.call('group.commit', {
      group, after: 0, body: junk(), info: junk(), add: [{ device: ece.engine.secrets.device, welcome: junk() }],
    })
    await until(async () => (await eve.net.call('sync', {})).events.length >= 0, 'sync')
  }
  await ada.engine.send(chat, { text: 'two' })
  await ece.sees(`d:${ada.id}`, 'two')
  ece.net.disconnect()
  await ece.connect()
  // She has withdrawn from the junk groups, so nobody can ring her through them either.
  await until(async () => {
    const page = await ece.net.call('sync', { known: {} })
    return !page.inbox.length && !page.events.length
  }, 'an empty inbox')
})

test('a member cannot break a group with rubbish', async () => {
  const [ada, ece, eve] = [await person('Ada'), await person('Ece'), await person('Eve')]
  const chat = await ada.engine.createGroup('Ekip', '', [ece.id, eve.id])
  const group = chat.slice(2)
  await until(async () => (await ece.db.chat(chat)) && (await eve.db.chat(chat)), 'invitation')
  await ece.engine.acceptRequest(chat)
  await ada.engine.send(chat, { text: 'before' })
  await ece.sees(chat, 'before')

  for (let i = 0; i < 6; i++) await eve.net.call('group.send', { group, body: junk(), nonce: randomId() })
  const { lastCommit } = await eve.net.call('group.info', { group })
  await eve.net.call('group.commit', { group, after: lastCommit, body: junk(), info: junk() })
  const broken = (await eve.net.call('group.info', { group })).lastCommit
  await ada.engine.send(chat, { text: 'after' })
  await ece.sees(chat, 'after')
  assert.equal((await ece.db.group(group))!.broken, false)

  // Even when they suspect having lost track, they carry on, although the group info is rubbish now.
  const record = (await ece.db.group(group))!
  const batch = ece.db.batch()
  batch.group({ ...record, broken: 'suspect' })
  await ece.db.commit(batch)
  await ece.engine.sync()
  assert.equal((await ece.db.group(group))!.broken, false)
  await ada.engine.send(chat, { text: 'still here' })
  await ece.sees(chat, 'still here')

  // Someone honest replaces the rubbish, and a recovered device can join again.
  await until(async () => (await ada.net.call('group.info', { group })).lastCommit > broken, 'repair', 25_000)
  await sleep(300)
  await ada.engine.pushVault()
  const second = await person('', ada.phrase)
  await until(async () => (await second.db.chat(chat))?.name === 'Ekip', 'rejoined')
})

test('a server restored from an old backup is noticed, and the chat goes on', async () => {
  const [ada, ece] = [await person('Ada'), await person('Ece')]
  const chat = await ada.engine.startDirect(ece.id)
  await ada.engine.send(chat, { text: 'one' })
  await ece.sees(`d:${ada.id}`, 'one')
  const record = (await ece.db.groups()).find((entry) => entry.chat === `d:${ada.id}`)!
  const batch = ece.db.batch()
  batch.group({ ...record, seq: record.seq + 50 })
  await ece.db.commit(batch)
  await ece.engine.sync()
  await ada.engine.send(chat, { text: 'two' })
  await ece.sees(`d:${ada.id}`, 'two')
  const messages = await ece.db.messages(`d:${ada.id}`)
  assert.ok(messages.some(({ body }) => body.t === 'notice' && body.notice.n === 'gap'))
})

test('names cannot hide or reverse what they say', () => {
  const file = { blob: randomId(), key: b64(random(32)), parts: 1, size: 5, name: 'photo\u202Egpj.exe\n', mime: 'image/png', expires: 1 }
  const content = read({ t: 'files', id: randomId(), text: '', files: [file] })
  assert.equal(content.t === 'files' && content.files[0]!.name, 'photogpj.exe')
  assert.deepEqual(read({ t: 'profile', name: 'Ada\u2066\u0007 🌿', avatar: '' }), { t: 'profile', name: 'Ada 🌿', avatar: '' })
})

test('release notes are complete and shown from the version last seen', () => {
  const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string }
  assert.equal(releases[0]!.version, version)
  for (const { notes } of releases) assert.equal(notes.en.length, notes.tr.length)
  const all = ['1.10.0', '1.9.1', '1.9.0'].map((version) => ({ version, notes: { en: [], tr: [] } }))
  assert.deepEqual(releasesSince('1.9.0', all).map(({ version }) => version), ['1.10.0', '1.9.1'])
  assert.deepEqual(releasesSince('1.10.0', all), [])
})
