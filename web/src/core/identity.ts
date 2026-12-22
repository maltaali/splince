/**
 * Who someone is.
 *
 * Twelve words → 128-bit seed → account key (Ed25519) → account id (hash of the public key).
 * Because the id *is* the key's fingerprint, whoever has the right id has the right key: the
 * server cannot substitute another one. Every device has its own key, certified by the account key.
 */
import { ed25519 } from '@noble/curves/ed25519.js'
import { sha256 } from '@noble/hashes/sha2.js'
import { entropyToMnemonic, generateMnemonic, mnemonicToEntropy, validateMnemonic } from '@scure/bip39'
import { wordlist } from '@scure/bip39/wordlists/english.js'
import {
  type AccountId, type DeviceId, type DeviceIdentity, idPrefix, signedStrings, TOKEN_LIFETIME,
} from '../../../shared/protocol.ts'
import { type Buf, b64, base32, concat, normaliseBase32, unb64, utf8 } from './bytes.ts'
import { derive } from './seal.ts'

const ID_LENGTH = 25

export interface Secrets {
  account: AccountId
  device: DeviceId
  /** The recovery phrase as entropy. Held so further devices can be linked. */
  seed: string
  accountKey: string
  deviceKey: string
  devicePrivateKey: string
  certificate: string
}

const idOf = (prefix: string, publicKey: Uint8Array) =>
  base32(sha256(concat(utf8(prefix), publicKey)), ID_LENGTH)

export const accountId = (publicKey: Uint8Array): AccountId => idOf(idPrefix.account, publicKey)
export const deviceId = (publicKey: Uint8Array): DeviceId => idOf(idPrefix.device, publicKey)

// ─── Recovery phrase ─────────────────────────────────────────────────────────

export const newPhrase = (): string => generateMnemonic(wordlist, 128)
export const phraseOf = (secrets: Secrets): string => entropyToMnemonic(unb64(secrets.seed), wordlist)
export const isWord = (word: string): boolean => wordlist.includes(word)
export const suggestWords = (start: string): string[] =>
  start ? wordlist.filter((word) => word.startsWith(start)).slice(0, 4) : []

export const cleanPhrase = (phrase: string): string =>
  phrase.toLowerCase().trim().split(/[\s,]+/).join(' ')
export const isPhrase = (phrase: string): boolean => {
  const clean = cleanPhrase(phrase)
  return clean.split(' ').length === 12 && validateMnemonic(clean, wordlist)
}

// ─── Keys ────────────────────────────────────────────────────────────────────

const accountPrivateKey = (seed: string) => derive(unb64(seed), 'account')

/** Creates a new device for the account behind the phrase. */
export function createSecrets(phrase: string): Secrets {
  const seed = b64(mnemonicToEntropy(cleanPhrase(phrase), wordlist))
  const accountPrivate = accountPrivateKey(seed)
  const accountPublic = ed25519.getPublicKey(accountPrivate)
  const devicePrivate = ed25519.utils.randomSecretKey()
  const devicePublic = ed25519.getPublicKey(devicePrivate)
  const statement = utf8(signedStrings.deviceCertificate(b64(devicePublic)))
  return {
    account: accountId(accountPublic),
    device: deviceId(devicePublic),
    seed,
    accountKey: b64(accountPublic),
    deviceKey: b64(devicePublic),
    devicePrivateKey: b64(devicePrivate),
    certificate: b64(ed25519.sign(statement, accountPrivate)),
  }
}

export const identityOf = (secrets: Secrets): DeviceIdentity => ({
  accountKey: secrets.accountKey,
  deviceKey: secrets.deviceKey,
  certificate: secrets.certificate,
})

export const vaultKey = (secrets: Secrets): Buf => derive(unb64(secrets.seed), 'vault')
export const backupKey = (secrets: Secrets): Buf => derive(unb64(secrets.seed), 'backup')

// ─── MLS credentials ─────────────────────────────────────────────────────────

/** Account public key (32 bytes) followed by the device certificate (64 bytes). */
export const credentialOf = (secrets: Secrets): Buf =>
  concat(unb64(secrets.accountKey), unb64(secrets.certificate))

export interface VerifiedDevice {
  account: AccountId
  device: DeviceId
  /** The device's public signature key. */
  key: string
}

/** Checks that the account in `credential` vouches for `key`. Throws otherwise. */
export function verifyDevice(credential: Uint8Array, key: Uint8Array): VerifiedDevice {
  if (credential.length !== 96) throw new Error('malformed credential')
  const accountKey = credential.slice(0, 32)
  const statement = utf8(signedStrings.deviceCertificate(b64(key)))
  if (!ed25519.verify(credential.slice(32), statement, accountKey))
    throw new Error('device is not certified by its account')
  return { account: accountId(accountKey), device: deviceId(key), key: b64(key) }
}

// ─── Signatures ──────────────────────────────────────────────────────────────

export const signWithDevice = (secrets: Secrets, message: string): string =>
  b64(ed25519.sign(utf8(message), unb64(secrets.devicePrivateKey)))

export const verifySignature = (key: string, message: string, signature: string): boolean =>
  ed25519.verify(unb64(signature), utf8(message), unb64(key))

const seconds = () => Math.floor(Date.now() / 1000)

export function createToken(secrets: Secrets, host: string): { token: string; expires: number } {
  const expires = seconds() + TOKEN_LIFETIME - 60
  const signature = signWithDevice(secrets, signedStrings.token(host, secrets.device, expires))
  return { token: `${secrets.device}.${expires}.${signature}`, expires }
}

export function signDeletion(secrets: Secrets, host: string) {
  const expires = seconds() + 300
  const statement = utf8(signedStrings.accountDeletion(host, secrets.account, expires))
  return { expires, signature: b64(ed25519.sign(statement, accountPrivateKey(secrets.seed))) }
}

// ─── Splince ID ──────────────────────────────────────────────────────────────

/** `ABCDE-FGHJK-…`, five groups of five. */
export const formatId = (account: AccountId): string => account.match(/.{5}/g)!.join('-')

/** Finds an id in typed text or in an invitation link. */
export function parseId(input: string): AccountId | null {
  const candidate = normaliseBase32(input.includes('#') ? (input.split('#add/')[1] ?? '') : input)
  return /^[0-9A-HJKMNP-TV-Z]{25}$/.test(candidate) ? candidate : null
}
