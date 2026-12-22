import { createHash, createPublicKey, verify } from 'node:crypto'
import { idPrefix } from '../../shared/protocol.ts'

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'

/** The first 125 bits of SHA-256(prefix || key) as 25 base32 characters. Clients compute the same. */
export function deriveId(kind: keyof typeof idPrefix, publicKey: Uint8Array): string {
  const digest = createHash('sha256').update(idPrefix[kind], 'utf8').update(publicKey).digest()
  let bits = digest.readBigUInt64BE(0) << 61n | digest.readBigUInt64BE(8) >> 3n
  let id = ''
  while (id.length < 25) {
    id = CROCKFORD.charAt(Number(bits & 31n)) + id
    bits >>= 5n
  }
  return id
}

export function verifySignature(publicKey: Uint8Array, message: string, signature: Uint8Array): boolean {
  try {
    const x = Buffer.from(publicKey).toString('base64url')
    const key = createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x }, format: 'jwk' })
    return verify(null, Buffer.from(message, 'utf8'), key, signature)
  } catch {
    return false // Not every 32-byte string is a usable key.
  }
}
