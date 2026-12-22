import { readdirSync, readFileSync } from 'node:fs'
import { svelte } from '@sveltejs/vite-plugin-svelte'
import { defineConfig, type Plugin } from 'vite'

const { version } = JSON.parse(readFileSync(new URL('package.json', import.meta.url), 'utf8'))

/** Tells the service worker which files make up the app, so it can store them for offline use. */
function serviceWorkerFiles(): Plugin {
  return {
    name: 'service-worker-files',
    generateBundle(_, bundle) {
      const worker = bundle['sw.js']
      if (worker?.type !== 'chunk') this.error('sw.js is missing')
      const files = Object.keys(bundle).filter((name) => name !== 'sw.js' && name !== 'index.html')
      for (const entry of readdirSync('public', { recursive: true, withFileTypes: true }))
        if (entry.isFile()) files.push(`${entry.parentPath}/${entry.name}`.replace(/^public\//, ''))
      worker.code = worker.code.replace('__FILES__', JSON.stringify(files.map((name) => `/${name}`)))
    },
  }
}

export default defineConfig({
  plugins: [svelte(), serviceWorkerFiles()],
  define: { __VERSION__: JSON.stringify(version) },
  build: {
    target: ['chrome120', 'safari17', 'firefox128'],
    modulePreload: { polyfill: false },
    assetsInlineLimit: 0,
    rolldownOptions: {
      input: { app: 'index.html', sw: 'src/sw.ts' },
      output: {
        entryFileNames: (chunk) => (chunk.name === 'sw' ? 'sw.js' : 'assets/[name]-[hash].js'),
      },
    },
  },
  server: {
    port: 5173,
    proxy: { '/api': { target: 'http://localhost:8080', ws: true } },
  },
})
