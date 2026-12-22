import { resolve } from 'node:path'
import { loadConfig } from './config.ts'
import { backup } from './db.ts'
import { startServer } from './server.ts'

// Everything written from here on, database and uploads alike, is for this user only.
process.umask(0o077)

const [command, file] = process.argv.slice(2)
try {
  const config = loadConfig(process.env)
  if (command === 'backup' && file) backup(config.dataDir, resolve(file))
  else if (command === undefined) await serve()
  else fail('Usage: main.ts [backup <file>]')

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
