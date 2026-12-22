import { createReadStream } from 'node:fs'
import type { Stats } from 'node:fs'
import { stat } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { extname, join, sep } from 'node:path'
import { pipeline } from 'node:stream/promises'

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.wav': 'audio/wav',
  '.txt': 'text/plain; charset=utf-8',
}
const ENCODINGS = [['br', '.br'], ['gzip', '.gz']] as const

/** Serves the web app. Paths without a file extension are routes of the app and get index.html. */
export async function serveStatic(root: string, path: string, req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (req.method !== 'GET' && req.method !== 'HEAD') return void res.writeHead(405, { allow: 'GET, HEAD' }).end()

  let file = resolveInside(root, path)
  let info = file ? await statFile(file) : null
  if (!info && !extname(path)) {
    file = join(root, 'index.html')
    info = await statFile(file)
  }
  if (!file || !info) return void res.writeHead(404, { 'content-type': 'text/plain' }).end('Not found\n')

  const type = TYPES[extname(file)] ?? 'application/octet-stream'
  const accepted = String(req.headers['accept-encoding'] ?? '')
  for (const [encoding, suffix] of ENCODINGS) {
    const compressed = new RegExp(`\\b${encoding}\\b`).test(accepted) ? await statFile(file + suffix) : null
    if (!compressed) continue
    res.setHeader('content-encoding', encoding)
    file += suffix
    info = compressed
    break
  }

  const etag = `W/"${info.size.toString(36)}-${Math.floor(info.mtimeMs).toString(36)}"`
  res.setHeader('vary', 'accept-encoding')
  res.setHeader('etag', etag)
  // `no-transform` keeps CDNs from injecting scripts that the content security policy would block anyway.
  res.setHeader('cache-control', path.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache, no-transform')
  if (req.headers['if-none-match'] === etag) return void res.writeHead(304).end()
  res.writeHead(200, { 'content-type': type, 'content-length': info.size })
  if (req.method === 'HEAD') return void res.end()
  await pipeline(createReadStream(file), res)
}

function resolveInside(root: string, path: string): string | null {
  let decoded: string
  try {
    decoded = decodeURIComponent(path)
  } catch {
    return null
  }
  const file = join(root, decoded)
  return file.startsWith(root + sep) && !/\0|\/\./.test(decoded) ? file : null
}

async function statFile(file: string): Promise<Stats | null> {
  try {
    const info = await stat(file)
    return info.isFile() ? info : null
  } catch {
    return null
  }
}
