import { mkdirSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { Accounts } from './accounts.ts'
import { Blobs } from './blobs.ts'
import type { Config } from './config.ts'
import { Db } from './db.ts'
import { Groups } from './groups.ts'
import { createHttpServer } from './http.ts'
import { RateLimiter } from './limits.ts'
import { createDispatch } from './ops.ts'
import { Pusher } from './push.ts'
import { Hub } from './realtime.ts'
import { Storage } from './storage.ts'

const HOUSEKEEPING_MS = 3600_000
const SWEEP_MS = 60_000

export interface RunningServer {
  port: number
  db: Db
  /** Expires old data. Runs every hour by itself. */
  housekeeping: () => Promise<void>
  close: () => Promise<void>
}

/** Wires the parts together and starts listening. */
export async function startServer(config: Config): Promise<RunningServer> {
  mkdirSync(config.dataDir, { recursive: true, mode: 0o700 })
  const db = new Db(config.dataDir)
  const groups = new Groups(db)
  const accounts = new Accounts(config, db, groups)
  const hub = new Hub(groups)
  const pusher = new Pusher(config, db, hub)
  const storage = new Storage(config, db)
  const blobs = new Blobs(config, db, storage)
  const limits = new RateLimiter()
  const dispatch = createDispatch({ config, db, accounts, groups, hub, pusher, blobs, limits, storage })
  const http = createHttpServer({ config, accounts, blobs, hub, limits, storage, dispatch })

  /** `close-account` runs in a process of its own, which cannot reach these connections. */
  const dropClosed = () => {
    for (const { device } of hub.sessions()) if (!accounts.has(device)) hub.revoke(device)
  }

  const housekeeping = async () => {
    // A device that stays connected for months never signs in again but is still in use.
    dropClosed()
    hub.sessions().forEach((session) => accounts.touch(session))
    accounts.expire()
    groups.expire(config.retentionDays)
    await blobs.expire()
    db.checkpoint()
  }
  await housekeeping()
  const timers = [
    setInterval(() => {
      limits.sweep()
      dropClosed()
    }, SWEEP_MS),
    setInterval(() => {
      housekeeping().catch((error: unknown) => console.error('Housekeeping failed:', error))
    }, HOUSEKEEPING_MS),
  ]

  await new Promise<void>((resolve, reject) => {
    http.once('error', reject).listen(config.port, config.host, resolve)
  })

  return {
    port: (http.address() as AddressInfo).port,
    db,
    housekeeping,
    close: async () => {
      timers.forEach((timer) => clearInterval(timer))
      const closed = new Promise((resolve) => http.close(resolve))
      // Running transfers get a moment to finish.
      setTimeout(() => http.closeAllConnections(), 3000).unref()
      await Promise.all([hub.close(), closed])
      await pusher.close()
      db.close()
    },
  }
}
