/** Preparing pictures, videos and recordings on the device before they are encrypted. */
import { b64, type Buf } from '../core/bytes.ts'
import type { FileRef } from '../core/model.ts'

/** A file ready to be uploaded, with everything the receiver needs to show it early. */
export interface Prepared {
  blob: Blob
  info: Pick<FileRef, 'name' | 'mime' | 'width' | 'height' | 'duration' | 'preview' | 'wave'>
}

const MAX_EDGE = 2048

const toBlob = (canvas: HTMLCanvasElement, quality: number): Promise<Blob> =>
  new Promise((resolve, reject) => {
    // Browsers that cannot write WebP fall back to PNG, which would be huge; use JPEG there.
    canvas.toBlob((webp) => {
      if (webp?.type === 'image/webp') return resolve(webp)
      canvas.toBlob((jpeg) => (jpeg ? resolve(jpeg) : reject(new Error('encoding failed'))), 'image/jpeg', quality)
    }, 'image/webp', quality)
  })

function draw(source: CanvasImageSource, width: number, height: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(width))
  canvas.height = Math.max(1, Math.round(height))
  canvas.getContext('2d')!.drawImage(source, 0, 0, canvas.width, canvas.height)
  return canvas
}

async function preview(source: CanvasImageSource, width: number, height: number): Promise<string> {
  const scale = 28 / Math.max(width, height)
  const blob = await toBlob(draw(source, width * scale, height * scale), 0.5)
  return b64(new Uint8Array(await blob.arrayBuffer()))
}

/**
 * Blanks the metadata boxes of an MP4 or QuickTime file, where phones note the place and the
 * device. Renaming a box to "free" keeps every offset in the file valid.
 */
export async function withoutMetadata(file: Blob): Promise<Blob> {
  const parts: BlobPart[] = []
  const header = async (at: number) => {
    const view = new DataView(await file.slice(at, at + 16).arrayBuffer())
    if (view.byteLength < 8) return null
    const type = String.fromCharCode(...new Uint8Array(view.buffer, 4, 4))
    const short = view.getUint32(0)
    const size = short === 0 ? file.size - at : short === 1 && view.byteLength === 16 ? Number(view.getBigUint64(8)) : short
    return size < 8 || at + size > file.size ? null : { type, size, start: short === 1 ? 16 : 8 }
  }
  for (let at = 0; at < file.size; ) {
    const box = await header(at)
    if (!box) return file // Not this kind of file.
    let content: BlobPart = file.slice(at, at + box.size)
    if ((box.type === 'moov' || box.type === 'meta' || box.type === 'uuid') && box.size < 64 * 1024 * 1024) {
      const bytes = new Uint8Array(await file.slice(at, at + box.size).arrayBuffer())
      if (box.type === 'moov') blankMetadata(bytes, box.start, bytes.length)
      else blank(bytes, 0, box.start, bytes.length)
      content = bytes
    }
    parts.push(content)
    at += box.size
  }
  return new Blob(parts, { type: file.type })
}

function blank(bytes: Uint8Array, at: number, header: number, size: number) {
  bytes.set([0x66, 0x72, 0x65, 0x65], at + 4) // "free"
  bytes.fill(0, at + header, at + size)
}

function blankMetadata(bytes: Uint8Array, from: number, to: number) {
  const view = new DataView(bytes.buffer)
  for (let at = from; at + 8 <= to; ) {
    const size = view.getUint32(at)
    const type = String.fromCharCode(...bytes.subarray(at + 4, at + 8))
    if (size < 8 || at + size > to) return
    if (type === 'udta' || type === 'meta' || type === 'uuid') blank(bytes, at, 8, size)
    else if (type === 'trak' || type === 'mdia') blankMetadata(bytes, at + 8, at + size)
    // Creation and modification time.
    else if (type === 'mvhd' || type === 'tkhd' || type === 'mdhd') bytes.fill(0, at + 12, at + (bytes[at + 8] === 1 ? 28 : 20))
    at += size
  }
}

/** Re-encoding shrinks the picture and drops metadata such as the place it was taken. */
async function prepareImage(file: File): Promise<Prepared> {
  const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' })
  const scale = Math.min(1, MAX_EDGE / Math.max(bitmap.width, bitmap.height))
  const [width, height] = [Math.round(bitmap.width * scale), Math.round(bitmap.height * scale)]
  const blob = await toBlob(draw(bitmap, width, height), 0.85)
  const info = {
    name: `photo.${blob.type === 'image/webp' ? 'webp' : 'jpg'}`,
    mime: blob.type, width, height, preview: await preview(bitmap, width, height),
  }
  bitmap.close()
  return { blob, info }
}

async function prepareVideo(file: File): Promise<Prepared> {
  const video = document.createElement('video')
  const url = URL.createObjectURL(file)
  try {
    video.muted = true
    video.playsInline = true
    video.src = url
    await new Promise((resolve, reject) => {
      video.onloadeddata = resolve
      video.onerror = reject
    })
    video.currentTime = Math.min(0.2, video.duration / 2)
    await new Promise((resolve) => (video.onseeked = resolve))
    const [width, height] = [video.videoWidth, video.videoHeight]
    return {
      blob: await withoutMetadata(file),
      info: {
        name: `video.${/\.(\w{2,4})$/.exec(file.name)?.[1] ?? 'mp4'}`, mime: file.type, width, height, duration: video.duration,
        preview: await preview(video, width, height),
      },
    }
  } finally {
    URL.revokeObjectURL(url)
  }
}

export async function prepare(file: File, original = false): Promise<Prepared> {
  const plain: Prepared = { blob: file, info: { name: file.name, mime: file.type || 'application/octet-stream' } }
  if (original) return { ...plain, info: { ...plain.info, mime: 'application/octet-stream' } }
  try {
    // Animated pictures would lose their animation.
    if (/^image\/(jpeg|png|webp|heic|heif|avif)$/.test(file.type)) return await prepareImage(file)
    if (file.type.startsWith('video/')) return await prepareVideo(file)
  } catch {
    // Not decodable here; it can still be sent as it is.
  }
  return plain
}

/** Square picture for profiles and groups, small enough to travel inside a message. */
export async function makeAvatar(file: File): Promise<string> {
  const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' })
  const side = Math.min(bitmap.width, bitmap.height)
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 160
  canvas.getContext('2d')!.drawImage(
    bitmap, (bitmap.width - side) / 2, (bitmap.height - side) / 2, side, side, 0, 0, 160, 160,
  )
  for (let quality = 0.8; ; quality -= 0.15) {
    const bytes = new Uint8Array(await (await toBlob(canvas, quality)).arrayBuffer())
    if (bytes.length < 16_000 || quality < 0.2) return b64(bytes)
  }
}

export const BARS = 40

export class Recorder {
  readonly #recorder: MediaRecorder
  /** A second take in WebM, only for listening in between: an unfinished MP4 often cannot be played. */
  readonly #draft: MediaRecorder | null
  readonly #draftChunks: Blob[] = []
  readonly #stream: MediaStream
  readonly #context = new AudioContext()
  readonly #analyser: AnalyserNode
  readonly #chunks: Blob[] = []
  readonly #levels: number[] = []
  readonly #timer: ReturnType<typeof setInterval>
  /** Milliseconds recorded before the current stretch, and when that began; null while paused. */
  #before = 0
  #since: number | null = Date.now()
  #closed = false

  private constructor(stream: MediaStream, onLevel: (level: number, seconds: number) => void) {
    this.#stream = stream
    // MP4 plays everywhere; older Chromium can only record WebM.
    const type = ['audio/mp4', 'audio/webm;codecs=opus'].find((t) => MediaRecorder.isTypeSupported(t))
    this.#recorder = new MediaRecorder(stream, { mimeType: type, audioBitsPerSecond: 40_000 })
    this.#recorder.ondataavailable = ({ data }) => this.#chunks.push(data)
    this.#recorder.start()
    const webm = 'audio/webm;codecs=opus'
    this.#draft = type === 'audio/mp4' && MediaRecorder.isTypeSupported(webm) ? new MediaRecorder(stream, { mimeType: webm, audioBitsPerSecond: 40_000 }) : null
    if (this.#draft) {
      this.#draft.ondataavailable = ({ data }) => this.#draftChunks.push(data)
      this.#draft.start()
    }
    this.#analyser = this.#context.createAnalyser()
    this.#analyser.fftSize = 1024
    this.#context.createMediaStreamSource(stream).connect(this.#analyser)
    this.#timer = setInterval(() => {
      if (this.#since === null) return
      const samples = new Float32Array(this.#analyser.fftSize)
      this.#analyser.getFloatTimeDomainData(samples)
      const level = Math.min(1, Math.max(...samples.map(Math.abs)) * 1.6)
      this.#levels.push(level)
      onLevel(level, this.seconds)
    }, 80)
  }

  static async start(onLevel: (level: number, seconds: number) => void) {
    return new Recorder(await navigator.mediaDevices.getUserMedia({ audio: true }), onLevel)
  }

  get seconds() {
    return (this.#before + (this.#since === null ? 0 : Date.now() - this.#since)) / 1000
  }
  /** Once closed, a recording can be heard and sent but not continued. */
  get closed() {
    return this.#closed
  }

  pause() {
    if (this.#since === null) return
    this.#before += Date.now() - this.#since
    this.#since = null
    this.#recorder.pause()
    this.#draft?.pause()
    this.#stream.getTracks().forEach((track) => (track.enabled = false))
  }
  resume() {
    if (this.#since !== null || this.#closed) return
    this.#stream.getTracks().forEach((track) => (track.enabled = true))
    this.#recorder.resume()
    this.#draft?.resume()
    this.#since = Date.now()
  }

  #blob = () => new Blob(this.#chunks, { type: this.#recorder.mimeType.split(';')[0] })

  /** What a paused recording sounds like so far. Not every browser can play an unfinished one. */
  async preview(): Promise<Blob> {
    if (this.#closed) return this.#blob()
    const source = this.#draft ?? this.#recorder
    const written = new Promise((resolve) => source.addEventListener('dataavailable', resolve, { once: true }))
    source.requestData()
    await written
    return this.#draft ? new Blob(this.#draftChunks, { type: 'audio/webm' }) : this.#blob()
  }

  /** Completes the recording and lets go of the microphone. */
  async close(): Promise<Blob> {
    if (!this.#closed) {
      this.pause()
      this.#closed = true
      const stopped = new Promise((resolve) => (this.#recorder.onstop = resolve))
      this.#recorder.stop()
      await stopped
      this.#release()
    }
    return this.#blob()
  }

  #release() {
    clearInterval(this.#timer)
    if (this.#draft && this.#draft.state !== 'inactive') this.#draft.stop()
    this.#stream.getTracks().forEach((track) => track.stop())
    void this.#context.close()
  }

  /** Loudness curve, 0–31 per bar. */
  get wave(): number[] {
    const size = this.#levels.length / BARS
    return Array.from({ length: BARS }, (_, bar) => {
      const part = this.#levels.slice(Math.floor(bar * size), Math.max(Math.floor((bar + 1) * size), Math.floor(bar * size) + 1))
      return Math.round(Math.max(0, ...part) * 31)
    })
  }

  async finish(): Promise<Prepared> {
    const blob = await this.close()
    return { blob, info: { name: `voice.${blob.type.split('/')[1]}`, mime: blob.type, duration: this.seconds, wave: this.wave } }
  }

  cancel() {
    if (this.#closed) return
    this.#closed = true
    this.#recorder.stop()
    this.#release()
  }
}

/** Only types a browser shows passively. Anything else, notably HTML and SVG, is just downloaded. */
export const safeType = (mime: string): string =>
  /^(image\/(jpeg|png|webp|gif|avif)|video\/(mp4|webm|quicktime)|audio\/(mp4|webm|mpeg|ogg|aac|wav|x-m4a))$/.test(mime)
    ? mime
    : 'application/octet-stream'

export function saveFile(bytes: Buf | Blob, name: string) {
  const blob = bytes instanceof Blob ? bytes : new Blob([bytes])
  const url = URL.createObjectURL(new Blob([blob], { type: 'application/octet-stream' }))
  const link = Object.assign(document.createElement('a'), { href: url, download: name })
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 30_000)
}
