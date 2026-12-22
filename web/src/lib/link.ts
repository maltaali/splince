/**
 * Linking a new device.
 *
 * The new device shows a one-time public key as a QR code. A signed-in device scans it, encrypts
 * the identity and history to that key, and leaves the result in a server mailbox named after the
 * key. The server only ever holds ciphertext, for at most ten minutes, readable once.
 */
import { x25519 } from '@noble/curves/ed25519.js'
import { sha256 } from '@noble/hashes/sha2.js'
import { b64, concat, unb64, utf8 } from '../core/bytes.ts'
import type { Uploaded } from '../core/files.ts'
import type { Network } from '../core/net.ts'
import { derive, importKey, openJson, sealJson } from '../core/seal.ts'

export interface LinkPackage {
  phrase: string
  history: Uploaded | null
}

const PREFIX = 'splince-link:'
const mailboxOf = (key: Uint8Array) => b64(sha256(concat(utf8('splince-mailbox-v1'), key)))
const sharedKey = (secret: Uint8Array, theirs: Uint8Array, receiver: Uint8Array) =>
  importKey(derive(concat(x25519.getSharedSecret(secret, theirs), receiver), 'link'))

export const parseLinkCode = (code: string): Uint8Array | null => {
  const value = code.trim()
  if (!/^splince-link:[\w-]{43}$/.test(value)) return null
  return unb64(value.slice(PREFIX.length))
}

export class LinkRequest {
  readonly #secret = x25519.utils.randomSecretKey()
  readonly #public = x25519.getPublicKey(this.#secret)
  readonly code = PREFIX + b64(this.#public)

  /** Polls until the other device has answered. */
  async wait(net: Network, signal: AbortSignal): Promise<LinkPackage> {
    for (;;) {
      signal.throwIfAborted()
      const { body } = await net.call('link.take', { mailbox: mailboxOf(this.#public) })
        .catch(() => ({ body: null }))
      if (body) {
        const bytes = unb64(body)
        const key = await sharedKey(this.#secret, bytes.slice(0, 32), this.#public)
        return openJson<LinkPackage>(key, bytes.slice(32))
      }
      await new Promise((resolve) => setTimeout(resolve, 1500))
    }
  }
}

export async function answerLink(net: Network, receiver: Uint8Array, contents: LinkPackage) {
  const secret = x25519.utils.randomSecretKey()
  const key = await sharedKey(secret, receiver, receiver)
  const body = b64(concat(x25519.getPublicKey(secret), await sealJson(key, contents)))
  await net.call('link.put', { mailbox: mailboxOf(receiver), body })
}
