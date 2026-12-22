import { resolve } from 'node:path'
import { Accounts } from './accounts.ts'
import { loadConfig } from './config.ts'
import { backup, Db } from './db.ts'
import { Groups } from './groups.ts'
import { startServer } from './server.ts'

// Everything written from here on, database and uploads alike, is for this user only.
process.umask(0o077)

const [command, argument] = process.argv.slice(2)
try {
  const config = loadConfig(process.env)
  if (command === 'backup' && argument) backup(config.dataDir, resolve(argument))
  else if (command === 'close-account' && argument) closeAccount(argument.replace(/[\s-]/g, '').toUpperCase())
  else if (command === undefined) await serve()
  else fail('Usage: main.ts [backup <file> | close-account <Splince ID>]')

  /** Works while the server runs, which disconnects the account within a minute. */
  function closeAccount(id: string): void {
    const db = new Db(config.dataDir)
    const closed = new Accounts(config, db, new Groups(db)).close(id)
    db.close()
    if (!closed) fail('There is no account with this ID on this server.')
    console.log('The account is closed.')
  }

  async function serve(): Promise<void> {
    const server = await startServer(config)
    console.log(`Splince is listening on ${config.host}:${server.port}`)
    if (!config.publicUrl) {
      console.warn('PUBLIC_URL is not set. Set it in production: sign-in tokens are bound to it.')
    }
    let stopping = false
    const stop = () => {
      if (stopping) return
      stopping = true
      void server.close().then(() => process.exit(0))
    }
    process.on('SIGTERM', stop)
    process.on('SIGINT', stop)
  }
} catch (error) {
  fail(error instanceof Error ? error.message : String(error))
}

function fail(message: string): never {
  console.error(message)
  process.exit(1)
}
