/**
 * Reading what other people's devices send.
 *
 * Decrypted does not mean well-formed: a member can run any software. Everything is checked here,
 * once, so the rest of the client can rely on the types. Throws if the content makes no sense;
 * optional details that are off are dropped.
 */
import { text, unb64 } from './bytes.ts'
import type { Content, FileRef, Mentions } from './model.ts'

type Loose = Record<string, unknown>

const refuse = (what: string): never => {
  throw new Error(`content refused: ${what}`)
}
const isObject = (value: unknown): value is Loose =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
const string = (value: unknown, max: number): string =>
  typeof value === 'string' ? value.slice(0, max) : refuse('not a text')
/**
 * Names stand between other words. Direction marks could turn "exe.jpg" around or rewrite the
 * sentence they appear in, and control characters have no business there.
 */
export const cleanName = (name: string): string =>
  name.replace(/[\p{Cc}\u2028\u2029\u202A-\u202E\u2066-\u2069]/gu, '')
const label = (value: unknown, max: number): string => cleanName(string(value, max))
const number = (value: unknown, min: number, max: number): number =>
  typeof value === 'number' && value >= min && value <= max ? value : refuse('not a number in range')
const matching = (value: unknown, pattern: RegExp): string =>
  typeof value === 'string' && pattern.test(value) ? value : refuse('malformed value')

const ID = /^[\w-]{8,64}$/
const ACCOUNT = /^[0-9A-Z]{25}$/
const BASE64 = /^[\w-]*$/
const EMOJI = /[\p{Extended_Pictographic}\p{Regional_Indicator}⃣]/u
export const BIO_LENGTH = 80
const YEAR = 366 * 86_400

/** `undefined` instead of an error, for details the message can do without. */
const maybe = <T>(read: () => T): T | undefined => {
  try {
    return read()
  } catch {
    return undefined
  }
}

/** Longest edge of a WebP, PNG or JPEG, or Infinity if the header cannot be read. */
export function imageEdge(bytes: Uint8Array): number {
  const at = (offset: number, length: number, little = false) => {
    let value = 0
    for (let i = 0; i < length; i++)
      value = value * 256 + (bytes[offset + (little ? length - 1 - i : i)] ?? NaN)
    return value
  }
  const tag = (offset: number) => String.fromCharCode(...bytes.subarray(offset, offset + 4))
  let edge = NaN
  if (tag(0) === 'RIFF' && tag(8) === 'WEBP') {
    if (tag(12) === 'VP8X') edge = Math.max(at(24, 3, true), at(27, 3, true)) + 1
    else if (tag(12) === 'VP8L') {
      const bits = at(21, 4, true)
      edge = Math.max(bits % 16_384, Math.floor(bits / 16_384) % 16_384) + 1
    } else if (tag(12) === 'VP8 ') edge = Math.max(at(26, 2, true) % 16_384, at(28, 2, true) % 16_384)
  } else if (at(0, 4) === 0x89504e47) edge = Math.max(at(16, 4), at(20, 4))
  else if (at(0, 2) === 0xffd8) {
    for (let offset = 2; bytes[offset] === 0xff; offset += 2 + at(offset + 2, 2)) {
      const marker = bytes[offset + 1]
      if (marker < 0xc0 || marker > 0xcf || marker === 0xc4 || marker === 0xc8 || marker === 0xcc) continue
      edge = Math.max(at(offset + 5, 2), at(offset + 7, 2))
      break
    }
  }
  return Number.isNaN(edge) ? Infinity : edge
}

/** A few bytes can describe a gigantic picture, so its size is read before anything draws it. */
export const isSmallImage = (value: unknown, maxLength: number, maxEdge = 512): value is string =>
  typeof value === 'string' && value.length <= maxLength && BASE64.test(value) &&
  (value === '' || (maybe(() => imageEdge(unb64(value))) ?? Infinity) <= maxEdge)

function readFile(value: unknown): FileRef {
  if (!isObject(value)) return refuse('not a file')
  const file: FileRef = {
    blob: matching(value.blob, /^[\w-]{22}$/),
    key: matching(value.key, /^[\w-]{43}$/),
    parts: number(value.parts, 1, 100_000),
    size: number(value.size, 0, 2 ** 40),
    name: label(value.name, 200),
    mime: string(value.mime, 100),
    expires: number(value.expires, 0, 2 ** 45),
  }
  const width = maybe(() => number(value.width, 1, 100_000))
  const height = maybe(() => number(value.height, 1, 100_000))
  const duration = maybe(() => number(value.duration, 0, YEAR))
  if (width && height) Object.assign(file, { width, height })
  if (duration !== undefined) file.duration = duration
  if (isSmallImage(value.preview, 8000)) file.preview = value.preview
  if (Array.isArray(value.wave) && value.wave.length <= 100)
    file.wave = value.wave.map((bar) => Math.min(31, Math.max(0, Math.round(Number(bar)) || 0)))
  return file
}

/** Names in a text. Only what stands behind an @ can be marked, or a sender could mark anything. */
function readMentions(value: unknown): { mentions?: Mentions } {
  if (!isObject(value)) return {}
  const entries = Object.entries(value)
    .filter((entry): entry is [string, string] => ACCOUNT.test(entry[0]) && typeof entry[1] === 'string')
    .map(([account, name]): [string, string] => [account, cleanName(name.slice(0, 61))])
    .filter(([, name]) => /^@\S/.test(name))
    .slice(0, 50)
  return entries.length ? { mentions: Object.fromEntries(entries) } : {}
}

export function readContent(bytes: Uint8Array): Content {
  const value: unknown = JSON.parse(text(bytes))
  if (!isObject(value)) return refuse('not an object')
  const id = () => matching(value.id, ID)
  switch (value.t) {
    case 'text':
    case 'files': {
      const common = {
        id: id(),
        text: string(value.text, 100_000),
        ...(value.reply === undefined ? {} : { reply: matching(value.reply, ID) }),
        ...(value.ttl === undefined ? {} : { ttl: number(value.ttl, 0, YEAR) }),
        ...(value.forwarded === true ? { forwarded: true as const } : {}),
        ...readMentions(value.mentions),
      }
      if (value.t === 'text') return { t: 'text', ...common }
      if (!Array.isArray(value.files) || !value.files.length || value.files.length > 30)
        return refuse('no files')
      return { t: 'files', ...common, files: value.files.map(readFile) }
    }
    case 'once': {
      const { preview: _, ...file } = readFile(value.file)
      if (!/^(image|video|audio)\//.test(file.mime)) return refuse('nothing to look at or listen to')
      return { t: 'once', id: id(), file, ...(value.ttl === undefined ? {} : { ttl: number(value.ttl, 0, YEAR) }) }
    }
    case 'opened':
      return { t: 'opened', id: id() }
    case 'edit':
      return { t: 'edit', id: id(), text: string(value.text, 100_000), ...readMentions(value.mentions) }
    case 'delete':
      return { t: 'delete', id: id() }
    case 'react': {
      const emoji = string(value.emoji, 32)
      return { t: 'react', id: id(), emoji: emoji && matching(emoji, EMOJI) }
    }
    case 'marks':
      return {
        t: 'marks',
        delivered: number(value.delivered, 0, Number.MAX_SAFE_INTEGER),
        read: number(value.read, 0, Number.MAX_SAFE_INTEGER),
      }
    case 'profile': {
      const bio = maybe(() => label(value.bio, BIO_LENGTH))?.trim()
      return {
        t: 'profile',
        name: label(value.name, 60),
        avatar: isSmallImage(value.avatar, 24_000) ? value.avatar : '',
        ...(bio ? { bio } : {}),
      }
    }
    case 'names': {
      const names = isObject(value.names) ? Object.entries(value.names) : []
      return {
        t: 'names',
        names: Object.fromEntries(
          names
            .filter(([account, name]) => ACCOUNT.test(account) && typeof name === 'string')
            .map(([account, name]) => [account, label(name, 60)]),
        ),
      }
    }
    case 'call':
      return value.state === 'ring'
        ? { t: 'call', id: id(), state: 'ring' }
        : { t: 'call', id: id(), state: 'end', seconds: number(value.seconds, 0, YEAR) }
    default:
      return refuse('unknown kind')
  }
}
