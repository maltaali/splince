/** Symmetric encryption: AES-256-GCM from the platform, always with a fresh random nonce. */
import { hkdf } from '@noble/hashes/hkdf.js'
import { sha256 } from '@noble/hashes/sha2.js'
import { type Buf, concat, random, text, utf8 } from './bytes.ts'

const NONCE = 12

export const importKey = (raw: Uint8Array): Promise<CryptoKey> =>
  crypto.subtle.importKey('raw', raw as Buf, 'AES-GCM', false, ['encrypt', 'decrypt'])

/** Derives an independent 256-bit key for one purpose. */
export const derive = (secret: Uint8Array, purpose: string): Buf =>
  hkdf(sha256, secret, undefined, utf8(`splince/${purpose}`), 32) as Buf

export async function seal(key: CryptoKey, plain: Uint8Array): Promise<Buf> {
  const iv = random(NONCE)
  const sealed = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, plain as Buf)
  return concat(iv, new Uint8Array(sealed))
}

export async function open(key: CryptoKey, sealed: Uint8Array): Promise<Buf> {
  const iv = sealed.slice(0, NONCE)
  return new Uint8Array(
    await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, sealed.slice(NONCE)),
  )
}

/** JSON with a length hidden up to `block` bytes. JSON ignores trailing spaces. */
export function padJson(value: unknown, block = 256): Buf {
  const json = utf8(JSON.stringify(value))
  const padded = new Uint8Array(Math.ceil((json.length + 1) / block) * block).fill(0x20)
  padded.set(json)
  return padded
}

export const sealJson = (key: CryptoKey, value: unknown) => seal(key, utf8(JSON.stringify(value)))
export const openJson = async <T>(key: CryptoKey, sealed: Uint8Array): Promise<T> =>
  JSON.parse(text(await open(key, sealed)))
