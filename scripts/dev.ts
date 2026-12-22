/** `npm run dev`: the server on :8080 with its data in ./data, the web client with hot reload on :5173. */
import { spawn } from 'node:child_process'

const root = new URL('..', import.meta.url).pathname
const run = (command: string, args: string[], cwd: string, env = {}) =>
  spawn(command, args, { cwd, stdio: 'inherit', env: { ...process.env, ...env } })

const children = [
  run('node', ['--watch', 'src/main.ts'], `${root}server`, {
    DATA_DIR: `${root}data`, PUBLIC_URL: 'http://localhost:5173', PORT: '8080',
  }),
  run('npx', ['vite'], `${root}web`),
]
const stop = () => children.forEach((child) => child.kill())
process.on('SIGINT', stop)
process.on('SIGTERM', stop)
for (const child of children) child.on('exit', stop)
