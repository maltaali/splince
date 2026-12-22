<script lang="ts">
  import { fade, scale } from 'svelte/transition'
  import { quintOut } from 'svelte/easing'
  import type { FileRef } from '../core/model.ts'
  import { app, t } from '../lib/app.svelte.ts'
  import { formatClock } from '../lib/format.ts'
  import { saveFile } from '../lib/media.ts'
  import Icon from './Icon.svelte'
  import Strands from './Strands.svelte'
  /** `once`: the only copy there is. It disappears with the viewer and cannot be saved from here. */
  let { file, once, onclose }: { file: FileRef; once?: string; onclose: () => void } = $props()

  let url = $state('')
  let failed = $state(false)
  let zoom = $state(1)
  let x = $state(0)
  let y = $state(0)
  $effect(() => {
    if (once) {
      url = once
      return app.guard(once)
    }
    app.fileUrl(file).then((value) => (url = value), () => (failed = true))
  })
  const audio = $derived(file.mime.startsWith('audio/'))
  let player = $state<HTMLAudioElement>()
  let paused = $state(true)
  let time = $state(0)
  const modal = (dialog: HTMLDialogElement) => {
    dialog.showModal()
    return () => dialog.close()
  }

  const pointers = new Map<number, PointerEvent>()
  let pinch = 0
  const spread = () => {
    const [a, b] = [...pointers.values()]
    return Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY)
  }
  function down(event: PointerEvent) {
    (event.currentTarget as Element).setPointerCapture(event.pointerId)
    pointers.set(event.pointerId, event)
    if (pointers.size === 2) pinch = spread() / zoom
  }
  function move(event: PointerEvent) {
    const before = pointers.get(event.pointerId)
    if (!before) return
    pointers.set(event.pointerId, event)
    if (pointers.size === 2) zoom = Math.min(5, Math.max(1, spread() / pinch))
    else {
      if (zoom > 1) x += event.clientX - before.clientX
      y += event.clientY - before.clientY
    }
  }
  function up(event: PointerEvent) {
    pointers.delete(event.pointerId)
    if (pointers.size) return
    if (zoom === 1 && Math.abs(y) > 110) return onclose()
    if (zoom === 1) x = y = 0
  }
  const toggle = () => { zoom = zoom > 1 ? 1 : 2.5; x = y = 0 }
</script>

<svelte:document onvisibilitychange={() => once && !audio && document.visibilityState === 'hidden' && onclose()} />

<dialog {@attach modal} oncancel={(event) => { event.preventDefault(); onclose() }} oncontextmenu={(event) => once && event.preventDefault()} transition:fade={{ duration: 180 }}>
  <div class="bar"><span class="mono ellipsis">{once ? t('once') : file.name}</span>
    {#if !once}<button class="icon" onclick={async () => saveFile(await app.fileBytes(file), file.name)} disabled={failed} aria-label={t('save')}><Icon name="download" /></button>{/if}
    <button class="icon" onclick={onclose} aria-label={t('close')}><Icon name="close" /></button></div>
  <div class="stage">
    {#if failed}<p>{t('fileGone')}</p>
    {:else if !url}<Strands level={0.8} height={60} weight={4} />
    {:else if audio}
      <!-- Played to the end, it is over. A phone may go dark meanwhile. -->
      <!-- svelte-ignore a11y_autoplay -->
      <audio bind:this={player} bind:paused bind:currentTime={time} src={url} autoplay onended={onclose}></audio>
      <div class="voice"><Strands level={paused ? 0 : 0.7} height={90} weight={5} />
        <button class="icon play" onclick={() => (paused ? void player?.play().catch(() => {}) : player?.pause())} aria-label={t(paused ? 'listen' : 'pauseListening')}><Icon name={paused ? 'play' : 'pause'} /></button>
        <span class="mono">{formatClock(time)} / {formatClock(file.duration ?? 0)}</span></div>
    {:else if file.mime.startsWith('video/')}
      <!-- svelte-ignore a11y_autoplay -->
      <video src={url} controls controlslist={once ? 'nodownload noremoteplayback' : undefined} disablepictureinpicture={!!once} autoplay playsinline><track kind="captions" /></video>
    {:else}
      <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
      <img src={url} alt={file.name} draggable="false" in:scale={{ start: 0.92, duration: 380, easing: quintOut }} style:transform="translate({x}px,{y}px) scale({zoom})"
        onpointerdown={down} onpointermove={move} onpointerup={up} onpointercancel={up} ondblclick={toggle} onwheel={(event) => { event.preventDefault(); zoom = Math.min(5, Math.max(1, zoom * (1 - event.deltaY / 500))); if (zoom === 1) x = y = 0 }} />
    {/if}
  </div>
</dialog>

<style>
  dialog { position: fixed; inset: 0; width: 100%; height: 100%; max-width: none; max-height: none; border: 0; background: #131412; color: #ECEBE6; }
  dialog[open] { display: flex; flex-direction: column; }
  .bar { display: flex; align-items: center; gap: 4px; padding: max(10px, env(safe-area-inset-top), var(--bar, 0px)) 12px 10px 20px; z-index: 1; } .bar span { flex: 1; font-size: 12px; opacity: .7; } .bar .icon:hover { background: #20211E; }
  .stage { flex: 1; min-height: 0; display: grid; place-items: center; padding-bottom: env(safe-area-inset-bottom); }
  .voice { width: min(420px, 80%); display: flex; flex-direction: column; align-items: center; gap: 20px; } .play { width: 64px; height: 64px; background: #ECEBE6 !important; color: #131412; }
  img, video { max-width: 100%; max-height: 100%; min-height: 0; object-fit: contain; grid-area: 1/1; } img { touch-action: none; cursor: zoom-in; }
</style>
