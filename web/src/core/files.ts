/**
 * Encrypted file transfer.
 *
 * Each file has its own random key and is split into parts, each sealed with AES-256-GCM. The nonce
 * is the part number, which is safe because a key is never used for a second file. Size and part
 * count travel in the encrypted message, so a shortened file is detected.
 */
import { LIMITS } from '../../../shared/protocol.ts'
import { type Buf, b64, concat, random, unb64 } from './bytes.ts'
import type { FileRef } from './model.ts'
import type { Network } from './net.ts'
import { importKey } from './seal.ts'

const PART = LIMITS.partBytes
const TAG = 16

/** Padmé: hides the exact size at a cost of at most 12 %. */
export function paddedSize(size: number): number {
  if (size < 1024) return 1024
  const exponent = Math.floor(Math.log2(size))
  const step = 2 ** (exponent - Math.floor(Math.log2(exponent)) - 1)
  return Math.ceil(size / step) * step
}

const nonce = (part: number): Buf => {
  const iv = new Uint8Array(12)
  new DataView(iv.buffer).setUint32(8, part)
  return iv
}

/** Runs `job` for 0…count-1, three at a time. */
async function inParallel(count: number, job: (index: number) => Promise<void>) {
  let next = 0
  const worker = async () => {
    while (next < count) await job(next++)
  }
  await Promise.all(Array.from({ length: Math.min(3, count) }, worker))
}

export type Uploaded = Pick<FileRef, 'blob' | 'key' | 'parts' | 'size' | 'expires'>

export async function upload(
  net: Network, file: Blob, onProgress: (fraction: number) => void = () => {}, signal?: AbortSignal,
): Promise<Uploaded> {
  const total = paddedSize(file.size)
  const parts = Math.ceil(total / PART)
  const rawKey = random(32)
  const key = await importKey(rawKey)
  const { blob, expires } = await net.call('blob.create', { parts, bytes: total + parts * TAG })
  let sent = 0
  await inParallel(parts, async (part) => {
    signal?.throwIfAborted()
    const start = part * PART
    const plain = new Uint8Array(Math.min(PART, total - start))
    plain.set(new Uint8Array(await file.slice(start, start + plain.length).arrayBuffer()))
    const sealed = await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce(part) }, key, plain)
    await retry(() => net.putPart(blob, part, new Uint8Array(sealed), signal), signal)
    onProgress(++sent / parts)
  })
  return { blob, key: b64(rawKey), parts, size: file.size, expires }
}

export async function download(
  net: Network, file: FileRef | Uploaded, onProgress: (fraction: number) => void = () => {},
  signal?: AbortSignal,
): Promise<Buf> {
  if (file.parts !== Math.ceil(paddedSize(file.size) / PART)) throw new Error('inconsistent file')
  const key = await importKey(unb64(file.key))
  const chunks: Buf[] = new Array(file.parts)
  let received = 0
  await inParallel(file.parts, async (part) => {
    const sealed = await retry(() => net.getPart(file.blob, part, signal), signal)
    chunks[part] = new Uint8Array(
      await crypto.subtle.decrypt({ name: 'AES-GCM', iv: nonce(part) }, key, sealed),
    )
    onProgress(++received / file.parts)
  })
  const whole = concat(...chunks)
  if (whole.length < file.size) throw new Error('file is incomplete')
  return whole.slice(0, file.size)
}

async function retry<T>(attempt: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  for (let tries = 0; ; tries++) {
    try {
      return await attempt()
    } catch (error) {
      const permanent = (error as { code?: string }).code !== undefined
      if (permanent || signal?.aborted || tries === 3) throw error
      await new Promise((resolve) => setTimeout(resolve, 600 * 2 ** tries))
    }
  }
}

const pipe = async (bytes: Uint8Array, through: GenericTransformStream): Promise<Buf> =>
  new Uint8Array(await new Response(new Blob([bytes as Buf]).stream().pipeThrough(through)).arrayBuffer())

export const compress = (bytes: Uint8Array) => pipe(bytes, new CompressionStream('gzip'))
export const decompress = (bytes: Uint8Array) => pipe(bytes, new DecompressionStream('gzip'))
