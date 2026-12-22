/** Encoding helpers. Everything binary on the wire is base64url without padding. */

export type Buf = Uint8Array<ArrayBuffer>

const encoder = new TextEncoder()
const decoder = new TextDecoder('utf-8', { fatal: true })

export const utf8 = (text: string): Buf => encoder.encode(text)
export const text = (bytes: Uint8Array): string => decoder.decode(bytes)

export function b64(bytes: Uint8Array): string {
  let binary = ''
  for (let i = 0; i < bytes.length; i += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '')
}

export function unb64(value: string): Buf {
  const binary = atob(value.replaceAll('-', '+').replaceAll('_', '/'))
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return bytes
}

export function concat(...parts: Uint8Array[]): Buf {
  const out = new Uint8Array(parts.reduce((size, part) => size + part.length, 0))
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}

export const random = (length: number): Buf => crypto.getRandomValues(new Uint8Array(length))
export const randomId = (): string => b64(random(16))

/** No I, L, O or U, so an id can be read aloud and typed without ambiguity. */
const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'

/** Encodes the first `length * 5` bits, most significant first. */
export function base32(bytes: Uint8Array, length: number): string {
  let out = ''
  for (let i = 0; i < length; i++) {
    const bit = i * 5
    const pair = (bytes[bit >> 3] << 8) | (bytes[(bit >> 3) + 1] ?? 0)
    out += CROCKFORD[(pair >> (11 - (bit & 7))) & 31]
  }
  return out
}

/** Accepts what people type: lower case, separators, and look-alike letters. */
export function normaliseBase32(input: string): string {
  return input
    .toUpperCase()
    .replace(/[\s-]/g, '')
    .replaceAll('O', '0')
    .replace(/[IL]/g, '1')
}
