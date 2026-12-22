/** All sounds are synthesised: three short notes, like the three strands. */
const NOTES = { join: [392, 523.25, 659.25], leave: [659.25, 523.25, 392], message: [659.25, 880] }

let shared: AudioContext | null = null

function note(context: AudioContext, frequency: number, at: number, length = 0.14, volume = 0.07) {
  const oscillator = context.createOscillator()
  const gain = context.createGain()
  oscillator.type = 'triangle'
  oscillator.frequency.value = frequency
  gain.gain.setValueAtTime(0, at)
  gain.gain.linearRampToValueAtTime(volume, at + 0.012)
  gain.gain.exponentialRampToValueAtTime(0.0001, at + length)
  oscillator.connect(gain).connect(context.destination)
  oscillator.start(at)
  oscillator.stop(at + length)
}

export function chime(name: keyof typeof NOTES) {
  shared ??= new AudioContext()
  if (shared.state === 'suspended') void shared.resume().catch(() => {})
  NOTES[name].forEach((frequency, index) => note(shared!, frequency, shared!.currentTime + index * 0.075))
}

function repeat(context: AudioContext, pattern: number[], every: number, volume: number) {
  const play = () =>
    pattern.forEach((frequency, i) => note(context, frequency, context.currentTime + i * 0.16, 0.3, volume))
  play()
  const timer = setInterval(play, every)
  return () => clearInterval(timer)
}

/** What a caller hears while waiting. */
export const ringback = (context: AudioContext) => repeat(context, [392, 392], 2600, 0.04)
/** What the person being called hears. */
export function ringtone() {
  shared ??= new AudioContext()
  void shared.resume().catch(() => {})
  return repeat(shared, [523.25, 659.25, 784, 659.25], 1900, 0.09)
}
