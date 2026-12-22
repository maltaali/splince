import { createHmac } from 'node:crypto'
import type { IceServer } from '../../shared/protocol.ts'
import type { Config } from './config.ts'
import { isRecord } from './validate.ts'

/** Relay credentials outlast any reasonable call and are useless afterwards. */
const TTL = 12 * 3600

/** STUN and TURN servers with fresh credentials that identify nobody. */
export async function iceServers({ stunUrls, turn }: Config): Promise<IceServer[]> {
  const stun = stunUrls.length ? [{ urls: stunUrls }] : []
  if (turn?.kind === 'shared-secret') {
    // coturn `use-auth-secret`: the user name is the expiry time, the password its HMAC.
    const username = String(Math.floor(Date.now() / 1000) + TTL)
    const credential = createHmac('sha1', turn.secret).update(username).digest('base64')
    return [...stun, { urls: turn.urls, username, credential }]
  }
  if (turn?.kind === 'cloudflare') {
    try {
      return await cloudflare(turn.keyId, turn.apiToken)
    } catch (error) {
      // Direct calls still work, so joining should not fail.
      console.warn(`No relay credentials from Cloudflare: ${error instanceof Error ? error.message : 'unknown error'}`)
    }
  }
  return stun
}

async function cloudflare(keyId: string, apiToken: string): Promise<IceServer[]> {
  const response = await fetch(
    `https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(keyId)}/credentials/generate-ice-servers`,
    {
      method: 'POST',
      headers: { authorization: `Bearer ${apiToken}`, 'content-type': 'application/json' },
      body: JSON.stringify({ ttl: TTL }),
      signal: AbortSignal.timeout(5000),
    },
  )
  if (!response.ok) throw new Error(`status ${response.status}`)
  const body: unknown = await response.json()
  if (!isRecord(body) || !Array.isArray(body.iceServers)) throw new Error('unexpected response')
  return body.iceServers.filter(isIceServer)
    // Browsers block port 53 and would wait for it to time out.
    .map((server) => ({ ...server, urls: server.urls.filter((url) => !/:53(\?|$)/.test(url)) }))
    .filter(({ urls }) => urls.length)
}

function isIceServer(value: unknown): value is IceServer {
  return isRecord(value) && Array.isArray(value.urls) && value.urls.every((url) => typeof url === 'string')
}
