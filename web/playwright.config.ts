import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { defineConfig } from '@playwright/test'

const port = 8099
const origin = `http://localhost:${port}`

/** Runs the built client on the real server. Each test creates its own identities. */
export default defineConfig({
  testDir: 'e2e',
  timeout: 60_000,
  workers: 1,
  reporter: 'line',
  expect: { timeout: 15_000 },
  use: {
    baseURL: origin,
    locale: 'en-US',
    actionTimeout: 10_000,
    trace: 'retain-on-failure',
    permissions: ['microphone', 'camera', 'clipboard-read', 'clipboard-write'],
    launchOptions: { args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] },
  },
  webServer: {
    command: 'node ../server/src/main.ts',
    url: `${origin}/api/health`,
    env: { PORT: String(port), PUBLIC_URL: origin, DATA_DIR: mkdtempSync(join(tmpdir(), 'splince-e2e-')), TRUST_PROXY: 'forwarded', STUN_URLS: 'stun:127.0.0.1:3478' },
  },
})
