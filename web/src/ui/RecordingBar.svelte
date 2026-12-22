<!-- Recording a voice message: pause, listen, continue, send. -->
<script lang="ts">
  import { onDestroy } from 'svelte'
  import { app, t } from '../lib/app.svelte.ts'
  import { formatClock } from '../lib/format.ts'
  import { type Prepared, Recorder } from '../lib/media.ts'
  import Icon from './Icon.svelte'
  import Strands from './Strands.svelte'
  let { onsend, onclose }: { onsend: (recording: Prepared, once: boolean) => void; onclose: () => void } = $props()

  let recorder = $state.raw<Recorder | null>(null)
  let level = $state(0)
  let seconds = $state(0)
  let paused = $state(false)
  let closed = $state(false)
  let once = $state(false)
  let wave = $state.raw<number[]>([])
  let gone = false

  Recorder.start((loud, time) => { level = loud; seconds = time }).then(
    (started) => (gone ? started.cancel() : (recorder = started)),
    () => { app.say(t('micDenied')); onclose() },
  )

  let audio: HTMLAudioElement | null = null
  let playing = $state(false)
  let at = $state(0)
  function silence() {
    if (audio) {
      audio.pause()
      URL.revokeObjectURL(audio.src)
    }
    audio = null
    playing = false
    at = 0
  }
  function toggle() {
    if (!recorder) return
    silence()
    if (paused) recorder.resume()
    else {
      recorder.pause()
      seconds = recorder.seconds
      wave = recorder.wave
    }
    paused = !paused
  }
  async function play(blob: Blob) {
    silence()
    const player = new Audio(URL.createObjectURL(blob))
    audio = player
    player.ontimeupdate = () => (at = player.currentTime)
    player.onended = () => { playing = false; at = 0 }
    player.onpause = () => (playing = false)
    player.onplay = () => (playing = true)
    await player.play()
  }
  async function listen() {
    if (!recorder) return
    if (audio) return void (playing ? audio.pause() : await audio.play().catch(() => {}))
    try {
      await play(await recorder.preview())
    } catch {
      // This browser needs the recording to be complete, which means it cannot be continued.
      const whole = await recorder.close()
      closed = true
      await play(whole).catch(silence)
    }
  }
  async function send() {
    const current = recorder
    if (!current) return
    silence()
    recorder = null
    if (current.seconds < 0.6) current.cancel()
    else onsend(await current.finish(), once)
    onclose()
  }
  onDestroy(() => { gone = true; silence(); recorder?.cancel() })
</script>

<div class="bar">
  <button class="icon red" onclick={onclose} aria-label={t('stopRecording')}><Icon name="trash" /></button>
  {#if paused}
    <button class="icon" onclick={listen} aria-label={t(playing ? 'pauseListening' : 'listen')}><Icon name={playing ? 'pause' : 'play'} size={20} /></button>
    <div class="wave" aria-hidden="true">{#each wave as bar, i}<i class={{ past: at > 0 && i / wave.length < at / seconds }} style:height="{12 + (bar / 31) * 88}%"></i>{/each}</div>
  {:else}<div class="live"><Strands level={0.15 + level} height={44} weight={3} speed={1.6} /></div>{/if}
  <span class="mono">{formatClock(playing ? at : seconds)}</span>
  {#if !closed}<button class="icon" disabled={!recorder} onclick={toggle} aria-label={t(paused ? 'resumeRecording' : 'pauseRecording')}><Icon name={paused ? 'mic' : 'pause'} size={20} /></button>{/if}
  <button class={['icon', { once }]} onclick={() => { once = !once; if (once) app.say(t('onceVoiceSend')) }} aria-pressed={once} aria-label={t('onceSend')} title={t('onceVoiceSend')}><Icon name="once" /></button>
  <button class="icon go" disabled={!recorder} onclick={send} aria-label={t('send')}><Icon name="send" /></button>
</div>

<style>
  .bar { display: flex; align-items: center; gap: 2px; border: 1px solid var(--line); border-radius: 26px; background: var(--surface); padding: 3px; }
  .red { color: var(--red); } .go { background: var(--ink); color: var(--paper); } .go:hover:not(:disabled) { background: var(--ink) !important; }
  .once, .once:hover { background: var(--yellow) !important; color: var(--on-yellow); }
  .live, .wave { flex: 1; min-width: 0; }
  .wave { height: 30px; display: flex; align-items: center; gap: 2px; } .wave i { flex: 1; background: currentColor; opacity: .35; } .wave .past { opacity: 1; background: var(--red); }
  .mono { padding: 0 6px; font-size: 13px; }
</style>
