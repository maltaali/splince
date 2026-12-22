/**
 * Load check, run by hand: `node test/load.ts` (Linux). Starts its own server process.
 * 200 sockets in 10 groups of 20; every member acknowledges in batches like a real client.
 */
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Client, groupOf, random } from './harness.ts'
import type { Server } from './harness.ts'

const GROUPS = 10
const MEMBERS = 20
const MESSAGES = 5000
const IN_FLIGHT = 50

const dir = mkdtempSync(join(tmpdir(), 'splince-load-'))
const child = spawn(process.execPath, [join(import.meta.dirname, '../src/main.ts')], {
  env: { ...process.env, PORT: '0', HOST: '127.0.0.1', DATA_DIR: dir, TRUST_PROXY: 'forwarded' }, stdio: ['ignore', 'pipe', 'inherit'],
})
const [line] = await once(child.stdout, 'data') as [Buffer]
const host = `127.0.0.1:${/:(\d+)/.exec(line.toString())![1]}`
const server = { host, url: `http://${host}`, clients: new Set() } as unknown as Server

let started = performance.now()
const clients: Client[] = []
for (let i = 0; i < GROUPS * MEMBERS; i += 20) {
  clients.push(...await Promise.all(Array.from({ length: 20 }, () => Client.create(server))))
}
console.log(`${clients.length} devices registered and connected in ${Math.round(performance.now() - started)} ms`)

const rooms = await Promise.all(Array.from({ length: GROUPS }, async (_, i) => {
  const members = clients.slice(i * MEMBERS, (i + 1) * MEMBERS)
  return { members, group: await groupOf(members[0]!, ...members.slice(1)) }
}))

const sentAt = new Map<string, number>()
const delays: number[] = []
const position = new Map<Client, number>()
let disordered = 0
const lastSeq = MESSAGES / GROUPS + 1
const done = rooms.flatMap(({ members, group }) => members.map((client) => new Promise<void>((resolve) => {
  position.set(client, 1)
  client.socket!.on('message', (data) => {
    const push = JSON.parse(data.toString()) as { ev?: string; event?: { seq: number; body: string } }
    if (push.ev !== 'event' || push.event!.seq === 1) return
    const { seq, body } = push.event!
    if (seq !== position.get(client)! + 1) disordered++
    position.set(client, seq)
    delays.push(performance.now() - sentAt.get(body)!)
    if (seq % 20 === 0 || seq === lastSeq) void client.call('ack', { cursors: { [group]: seq } })
    if (seq === lastSeq) resolve()
  })
})))

started = performance.now()
let next = 0
await Promise.all(Array.from({ length: IN_FLIGHT }, async () => {
  for (let i = next++; i < MESSAGES; i = next++) {
    const { members, group } = rooms[i % GROUPS]!
    const body = random(400)
    sentAt.set(body, performance.now())
    await members[Math.floor(i / GROUPS) % MEMBERS]!.call('group.send', { group, body, nonce: random() })
  }
}))
await Promise.all(done)
const seconds = (performance.now() - started) / 1000

delays.sort((a, b) => a - b)
const percentile = (p: number) => delays[Math.floor(delays.length * p)]!.toFixed(1)
console.log(`${MESSAGES} messages, ${delays.length} deliveries in ${seconds.toFixed(1)} s: ${Math.round(MESSAGES / seconds)} messages/s, ${Math.round(delays.length / seconds)} deliveries/s`)
console.log(`delivery delay p50 ${percentile(0.5)} ms, p99 ${percentile(0.99)} ms, max ${delays.at(-1)!.toFixed(1)} ms; out of order: ${disordered}`)
console.log(`server memory: ${/VmRSS:\s+(\d+)/.exec(readFileSync(`/proc/${child.pid}/status`, 'utf8'))?.[1]} kB`)

child.kill('SIGTERM')
await once(child, 'exit')
rmSync(dir, { recursive: true })
process.exit(0)
