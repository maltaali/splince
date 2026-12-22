/**
 * Voice rooms: a WebRTC mesh, so audio flows directly between participants and is encrypted with
 * keys only they have. The handshake that authenticates those keys travels in signed, encrypted
 * frames (see `Engine.sendEphemeral`), which is what makes the call end-to-end encrypted: the
 * server relays the frames but cannot replace a fingerprint.
 */
import type { AccountId, DeviceId, GroupId, IceServer } from '../../../shared/protocol.ts'
import { randomId } from '../core/bytes.ts'
import { type Engine, type EphemeralEvent, RING_TIME } from '../core/engine.ts'
import type { ChatId } from '../core/model.ts'
import { chime, ringback } from './sounds.ts'

export class Participant {
  readonly device: DeviceId
  readonly account: AccountId
  connected = $state(false)
  muted = $state(false)
  /** 0–1, for the speaking indicator. */
  level = $state(0)

  constructor(device: DeviceId, account: AccountId) {
    this.device = device
    this.account = account
  }
}

interface Peer {
  participant: Participant
  connection: RTCPeerConnection
  session: string
  audio: HTMLAudioElement
  early: RTCIceCandidateInit[]
  analyser?: AnalyserNode
}

export type VoiceError = 'microphone' | 'full' | 'offline'

export class Voice {
  /** Who is in which room, for all groups. */
  rooms = $state.raw<ReadonlyMap<GroupId, DeviceId[]>>(new Map())
  chat = $state<ChatId | null>(null)
  joining = $state(false)
  muted = $state(false)
  level = $state(0)
  startedAt = $state<number | null>(null)
  participants = $state.raw<Participant[]>([])
  /** An outgoing call nobody has answered yet. */
  ringing = $state(false)

  readonly #engine: Engine
  readonly #relayOnly: () => boolean
  #group: GroupId | null = null
  #ice: IceServer[] = []
  #peers = new Map<DeviceId, Peer>()
  #stream: MediaStream | null = null
  #context: AudioContext | null = null
  #own: AnalyserNode | null = null
  #meter: ReturnType<typeof setInterval> | undefined
  #ringTimer: ReturnType<typeof setTimeout> | undefined
  #stopRingback: (() => void) | null = null
  #callId: string | null = null
  #answered = false
  #wakeLock: WakeLockSentinel | null = null

  constructor(engine: Engine, relayOnly: () => boolean) {
    this.#engine = engine
    this.#relayOnly = relayOnly
  }

  // ─── Joining ───────────────────────────────────────────────────────────────

  /** `ring` calls the other person of a direct chat; otherwise this just enters the room. */
  async join(chat: ChatId, ring: boolean): Promise<VoiceError | null> {
    if (this.chat === chat) return null
    if (this.chat) await this.leave()
    this.chat = chat
    this.joining = true
    this.#context = new AudioContext()
    try {
      this.#stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      })
    } catch {
      await this.leave()
      return 'microphone'
    }
    try {
      this.#own = this.#analyse(this.#stream)
      const group = await this.#engine.voiceGroup(chat)
      const { devices, ice } = await this.#engine.net.call('voice.join', { group })
      if (this.chat !== chat) return null
      this.#group = group
      this.#ice = ice
      this.joining = false
      this.startedAt = devices.length ? Date.now() : null
      this.#answered = devices.length > 0
      if (ring && !devices.length) await this.#ring(chat)
      else chime('join')
      for (const device of devices) await this.#connect(device, true)
      this.#meter = setInterval(() => this.#measure(), 80)
      this.#wakeLock = (await navigator.wakeLock?.request('screen').catch(() => null)) ?? null
      return null
    } catch (error) {
      await this.leave()
      return (error as { code?: string }).code === 'full' ? 'full' : 'offline'
    }
  }

  async #ring(chat: ChatId) {
    this.ringing = true
    this.#stopRingback = ringback(this.#context!)
    this.#callId = await this.#engine.ring(chat)
    this.#ringTimer = setTimeout(() => this.leave(), RING_TIME)
  }
  #stopRinging() {
    this.ringing = false
    clearTimeout(this.#ringTimer)
    this.#stopRingback?.()
    this.#stopRingback = null
  }

  async leave() {
    const [chat, group, callId, startedAt] = [this.chat, this.#group, this.#callId, this.startedAt]
    this.#stopRinging()
    clearInterval(this.#meter)
    for (const device of [...this.#peers.keys()]) this.#disconnect(device)
    this.#stream?.getTracks().forEach((track) => track.stop())
    if (group) chime('leave')
    const context = this.#context
    setTimeout(() => context?.close().catch(() => {}), 600)
    this.#wakeLock?.release().catch(() => {})
    Object.assign(this, { chat: null, joining: false, muted: false, level: 0, startedAt: null })
    this.#group = this.#callId = this.#stream = this.#context = this.#own = this.#wakeLock = null
    if (group) await this.#engine.net.call('voice.leave', { group }).catch(() => {})
    if (chat && callId) {
      const seconds = this.#answered && startedAt ? Math.round((Date.now() - startedAt) / 1000) : 0
      await this.#engine.endCall(chat, callId, Math.max(seconds, this.#answered ? 1 : 0))
    }
  }

  setMuted(muted: boolean) {
    this.muted = muted
    this.#stream?.getAudioTracks().forEach((track) => (track.enabled = !muted))
    if (this.#group) this.#send({ t: 'voice', muted })
  }

  /** Tells a caller that we will not pick up. */
  decline = (group: GroupId) => this.#engine.sendEphemeral(group, { t: 'decline' }).catch(() => {})

  // ─── Server and peer events ────────────────────────────────────────────────

  /** After a reconnect the server only reports rooms with people in them. */
  async reconnected() {
    this.rooms = new Map()
    const group = this.#group
    if (!group) return
    const { devices } = await this.#engine.net.call('voice.join', { group })
    for (const device of devices) if (!this.#peers.has(device)) await this.#connect(device, true)
  }

  roomChanged(group: GroupId, devices: DeviceId[]) {
    const rooms = new Map(this.rooms)
    devices.length ? rooms.set(group, devices) : rooms.delete(group)
    this.rooms = rooms
    if (group !== this.#group) return
    for (const device of this.#peers.keys())
      if (!devices.includes(device)) {
        this.#disconnect(device)
        chime('leave')
      }
    // The other person hung up: a call between two ends for both.
    if (this.#answered && this.chat?.startsWith('d:') && !this.#peers.size) void this.leave()
  }

  async receive({ chat, group, device, frame }: EphemeralEvent) {
    if (group !== this.#group) return
    // Only those the room lists may connect, so nobody listens without being seen.
    if (frame.t !== 'decline' && !this.rooms.get(group)?.includes(device)) return
    const peer = this.#peers.get(device)
    switch (frame.t) {
      case 'voice':
        if (peer) peer.participant.muted = frame.muted
        break
      case 'decline':
        if (this.ringing && chat === this.chat && chat.startsWith('d:')) await this.leave()
        break
      case 'offer': {
        // Both sides may offer at once after a lost connection. The lower id wins, on both sides.
        if (peer && peer.session !== frame.session && peer.connection.signalingState === 'have-local-offer'
          && this.#engine.secrets.device < device)
          return this.#send({ t: 'offer', session: peer.session, sdp: peer.connection.localDescription!.sdp }, device)
        const target = peer?.session === frame.session ? peer : await this.#connect(device, false, frame.session)
        if (!target) return
        await target.connection.setRemoteDescription({ type: 'offer', sdp: frame.sdp })
        await target.connection.setLocalDescription()
        this.#send({ t: 'answer', session: frame.session, sdp: target.connection.localDescription!.sdp }, device)
        await this.#addEarly(target)
        if (this.muted) this.#send({ t: 'voice', muted: true }, device)
        break
      }
      case 'answer':
        if (peer?.session !== frame.session || peer.connection.signalingState !== 'have-local-offer') return
        await peer.connection.setRemoteDescription({ type: 'answer', sdp: frame.sdp })
        await this.#addEarly(peer)
        if (this.muted) this.#send({ t: 'voice', muted: true }, device)
        break
      case 'ice':
        if (peer?.session !== frame.session) return
        if (peer.connection.remoteDescription)
          await peer.connection.addIceCandidate(frame.candidate).catch(() => {})
        else if (peer.early.length < 100) peer.early.push(frame.candidate)
    }
  }

  async #addEarly(peer: Peer) {
    for (const candidate of peer.early.splice(0))
      await peer.connection.addIceCandidate(candidate).catch(() => {})
  }

  #send(frame: Parameters<Engine['sendEphemeral']>[1], to?: DeviceId) {
    if (this.#group) this.#engine.sendEphemeral(this.#group, frame, to).catch(() => {})
  }

  // ─── Connections ───────────────────────────────────────────────────────────

  async #connect(device: DeviceId, offer: boolean, session = randomId()): Promise<Peer | null> {
    const record = await this.#engine.db.group(this.#group!)
    const member = record?.members.find((candidate) => candidate.device === device)
    if (!member || !this.#stream) return null
    this.#disconnect(device)

    const connection = new RTCPeerConnection({
      iceServers: this.#ice,
      iceTransportPolicy: this.#relayOnly() ? 'relay' : 'all',
      bundlePolicy: 'max-bundle',
    })
    const audio = new Audio()
    audio.autoplay = true
    const peer: Peer = {
      participant: new Participant(device, member.account), connection, session, audio, early: [],
    }
    this.#peers.set(device, peer)
    this.#publish()

    for (const track of this.#stream.getAudioTracks()) connection.addTrack(track, this.#stream)
    connection.ontrack = ({ streams: [stream] }) => {
      audio.srcObject = stream
      audio.play().catch(() => {})
      peer.analyser = this.#analyse(stream)
    }
    connection.onicecandidate = ({ candidate }) => {
      if (candidate) this.#send({ t: 'ice', session, candidate: candidate.toJSON() }, device)
    }
    connection.onconnectionstatechange = () => {
      const { connectionState } = connection
      peer.participant.connected = connectionState === 'connected'
      if (connectionState === 'connected' && !this.#answered) {
        this.#answered = true
        this.#stopRinging()
        this.startedAt = Date.now()
        chime('join')
      }
      // Networks change mid-call. One side, always the same, starts over.
      if (connectionState === 'failed' && this.#engine.secrets.device < device)
        void this.#negotiate(peer, true)
    }
    if (offer) await this.#negotiate(peer)
    return peer
  }

  async #negotiate(peer: Peer, restart = false) {
    if (restart) peer.connection.restartIce()
    await peer.connection.setLocalDescription()
    const sdp = peer.connection.localDescription!.sdp
    this.#send({ t: 'offer', session: peer.session, sdp }, peer.participant.device)
  }

  #disconnect(device: DeviceId) {
    const peer = this.#peers.get(device)
    if (!peer) return
    this.#peers.delete(device)
    peer.connection.onconnectionstatechange = null
    peer.connection.close()
    peer.audio.srcObject = null
    this.#publish()
  }
  #publish() {
    this.participants = [...this.#peers.values()].map((peer) => peer.participant)
  }

  // ─── Levels ────────────────────────────────────────────────────────────────

  #analyse(stream: MediaStream): AnalyserNode {
    const analyser = this.#context!.createAnalyser()
    analyser.fftSize = 512
    this.#context!.createMediaStreamSource(stream).connect(analyser)
    return analyser
  }

  #measure() {
    const read = (analyser: AnalyserNode | null | undefined, previous: number) => {
      if (!analyser) return 0
      const samples = new Float32Array(analyser.fftSize)
      analyser.getFloatTimeDomainData(samples)
      const rms = Math.sqrt(samples.reduce((sum, value) => sum + value * value, 0) / samples.length)
      const level = Math.min(1, Math.max(0, (rms - 0.006) * 9))
      return level > previous ? level : previous * 0.8 + level * 0.2
    }
    this.level = this.muted ? 0 : read(this.#own, this.level)
    for (const { participant, analyser } of this.#peers.values())
      participant.level = participant.muted ? 0 : read(analyser, participant.level)
  }
}
