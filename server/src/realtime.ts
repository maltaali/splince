import { WebSocket } from 'ws'
import type { RawData } from 'ws'
import { LIMITS } from '../../shared/protocol.ts'
import type { Reply, ServerPush } from '../../shared/protocol.ts'
import type { Session } from './accounts.ts'
import { ApiError } from './errors.ts'
import type { Groups } from './groups.ts'
import { isRecord } from './validate.ts'

/** Unsent bytes after which a socket counts as stuck. Its client catches up with `sync`. */
const MAX_BACKLOG = 16 * 1024 ** 2
const HEARTBEAT_MS = 30_000
/** How long a voice participant may be disconnected before leaving the room. */
const VOICE_GRACE_MS = 10_000
const CLOSE_MS = 3000
/** Before `auth` only short messages are expected. */
export const ANONYMOUS_BYTES = 64 * 1024

/** Whoever sent a request, over either transport. */
export interface Caller {
  readonly address: string
  /** The Host header the client connected to. */
  readonly host: string
  readonly session: Session | null
}

export class Connection implements Caller {
  readonly socket: WebSocket
  readonly address: string
  readonly host: string
  session: Session | null = null
  active = false
  alive = true

  constructor(socket: WebSocket, address: string, host: string) {
    this.socket = socket
    this.address = address
    this.host = host
  }

  send(text: string): void {
    if (this.socket.readyState !== WebSocket.OPEN) return
    if (this.socket.bufferedAmount > MAX_BACKLOG) this.socket.terminate()
    else this.socket.send(text)
  }
}

/** A device's place in a voice room, tied to the connection that joined. */
interface Seat {
  group: string
  connection: Connection
  leaving?: NodeJS.Timeout
}

/** Runs one operation. Rejects with nothing but `ApiError`. */
export type Dispatch = (request: Record<string, unknown>, size: number, caller: Caller) => Promise<unknown>

/** Who is connected right now, and what they are told. Nothing in here is ever stored. */
export class Hub {
  readonly #groups: Groups
  readonly #connections = new Set<Connection>()
  readonly #devices = new Map<string, Set<Connection>>()
  readonly #seats = new Map<string, Seat>()
  readonly #rooms = new Map<string, Set<string>>()
  readonly #heartbeat = setInterval(() => this.#dropDead(), HEARTBEAT_MS).unref()

  constructor(groups: Groups) {
    this.#groups = groups
  }

  accept(connection: Connection, dispatch: Dispatch): void {
    const { socket } = connection
    this.#connections.add(connection)
    socket.on('pong', () => (connection.alive = true))
    socket.on('message', (data, binary) => void this.#receive(connection, dispatch, data, binary))
    socket.on('close', () => this.#forget(connection))
    socket.on('error', () => socket.terminate()) // Protocol violations and resets are the client's problem.
  }

  async #receive(connection: Connection, dispatch: Dispatch, data: RawData, binary: boolean): Promise<void> {
    const text = data.toString()
    const request = parse(text)
    const id = request?.id
    if (binary || !request || typeof id !== 'number' || (!connection.session && text.length > ANONYMOUS_BYTES)) {
      connection.socket.close(1008)
      return
    }
    let reply: Reply | { re: number; ok: true; result: unknown }
    try {
      reply = { re: id, ok: true, result: await dispatch(request, text.length, connection) }
    } catch (error) {
      reply = { re: id, ok: false, error: error instanceof ApiError ? error.code : 'internal' }
    }
    connection.send(JSON.stringify(reply))
    if (request.op === 'auth' && reply.ok) this.#announceRooms(connection)
  }

  signIn(connection: Connection, session: Session): void {
    if (connection.session && connection.session.device !== session.device) throw new ApiError('bad_request')
    connection.session = session
    const connections = this.#devices.get(session.device) ?? new Set()
    this.#devices.set(session.device, connections.add(connection))
  }

  #forget(connection: Connection): void {
    this.#connections.delete(connection)
    const device = connection.session?.device
    if (!device) return
    const connections = this.#devices.get(device)
    connections?.delete(connection)
    if (!connections?.size) this.#devices.delete(device)

    const seat = this.#seats.get(device)
    if (seat?.connection === connection) {
      seat.leaving = setTimeout(() => this.leaveVoice(device), VOICE_GRACE_MS).unref()
    }
  }

  #dropDead(): void {
    for (const connection of this.#connections) {
      if (connection.alive) connection.socket.ping()
      else connection.socket.terminate()
      connection.alive = false
    }
  }

  /** Sockets of one address that have not signed in. */
  anonymousFrom(address: string): number {
    let count = 0
    for (const connection of this.#connections) if (!connection.session && connection.address === address) count++
    return count
  }

  sessions(): Session[] {
    return [...this.#connections].flatMap(({ session }) => session ?? [])
  }

  isActive(device: string): boolean {
    return [...(this.#devices.get(device) ?? [])].some(({ active }) => active)
  }

  send(device: string, push: ServerPush): void {
    this.#sendText([device], JSON.stringify(push))
  }

  /** Sends to the connected devices among the members of a group. */
  broadcast(group: string, push: ServerPush, except: string[] = []): void {
    this.#sendText(this.#groups.members(group).filter((device) => !except.includes(device)), JSON.stringify(push))
  }

  #sendText(devices: string[], text: string): void {
    for (const device of devices) this.#devices.get(device)?.forEach((connection) => connection.send(text))
  }

  /** Ends all sessions of a device that no longer exists. */
  revoke(device: string): void {
    this.leaveVoice(device)
    this.send(device, { ev: 'revoked' })
    for (const connection of this.#devices.get(device) ?? []) {
      connection.session = null
      setImmediate(() => connection.socket.close(1000)) // After the reply, in case the device removed itself.
    }
    this.#devices.delete(device)
  }

  // ─── Voice rooms ───────────────────────────────────────────────────────────

  /** Returns who else is in the room. A device sits in one room at a time. */
  joinVoice(group: string, device: string, connection: Connection): string[] {
    const room = this.#rooms.get(group) ?? new Set()
    if (!room.has(device) && room.size >= LIMITS.voiceParticipants) throw new ApiError('full')
    const seat = this.#seats.get(device)
    clearTimeout(seat?.leaving)
    if (seat && seat.group !== group) this.leaveVoice(device)

    this.#seats.set(device, { group, connection })
    if (!room.has(device)) {
      this.#rooms.set(group, room.add(device))
      this.broadcast(group, this.#roomState(group))
    }
    return [...room].filter((other) => other !== device)
  }

  /** Leaves the given room, or whichever one the device is in. */
  leaveVoice(device: string, group?: string): void {
    const seat = this.#seats.get(device)
    if (!seat || (group && seat.group !== group)) return
    clearTimeout(seat.leaving)
    this.#seats.delete(device)
    const room = this.#rooms.get(seat.group)
    room?.delete(device)
    if (!room?.size) this.#rooms.delete(seat.group)
    this.broadcast(seat.group, this.#roomState(seat.group))
  }

  /** Tells a device about an ongoing call it could not have heard of before. */
  announceRoom(group: string, device: string): void {
    if (this.#rooms.has(group)) this.send(device, this.#roomState(group))
  }

  #announceRooms(connection: Connection): void {
    if (!connection.session) return
    for (const group of this.#groups.of(connection.session.device)) {
      if (this.#rooms.has(group)) connection.send(JSON.stringify(this.#roomState(group)))
    }
  }

  #roomState(group: string): ServerPush {
    return { ev: 'voice', group, devices: [...(this.#rooms.get(group) ?? [])] }
  }

  /** Says goodbye to everyone and waits until they are gone, by force if necessary. */
  async close(): Promise<void> {
    clearInterval(this.#heartbeat)
    const sockets = [...this.#connections].map(({ socket }) => socket)
    const gone = sockets.map((socket) => new Promise((resolve) => socket.once('close', resolve)))
    sockets.forEach((socket) => socket.close(1001))
    const force = setTimeout(() => sockets.forEach((socket) => socket.terminate()), CLOSE_MS)
    await Promise.all(gone)
    clearTimeout(force)
    this.#seats.forEach(({ leaving }) => clearTimeout(leaving))
  }
}

function parse(text: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(text)
    return isRecord(value) ? value : null
  } catch {
    return null
  }
}
