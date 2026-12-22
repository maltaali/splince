// Runs the server with PM2 instead of Docker, see deploy/pm2.sh.
// One process only: open connections and voice rooms live in its memory.
module.exports = {
  apps: [
    {
      name: 'splince',
      cwd: __dirname,
      script: 'server/src/main.ts',
      interpreter: process.env.SPLINCE_NODE || 'node',
      interpreter_args: '--env-file=.env',
      exec_mode: 'fork',
      instances: 1,
      kill_timeout: 10_000,
      // Only the tunnel or reverse proxy on this machine may connect. Everything else comes from .env.
      env: { NODE_ENV: 'production', HOST: '127.0.0.1' },
    },
  ],
}
