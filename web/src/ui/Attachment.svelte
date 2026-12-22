<script lang="ts">
  import type { FileRef } from '../core/model.ts'
  import { app, formatSize, t } from '../lib/app.svelte.ts'
  import { formatClock } from '../lib/format.ts'
  import { safeType, saveFile } from '../lib/media.ts'
  import Icon from './Icon.svelte'
  import Strands from './Strands.svelte'

  let { file, own, auto, onview }: { file: FileRef; own: boolean; auto: boolean; onview: (file: FileRef) => void } = $props()
  const type = $derived(safeType(file.mime))
  const kind = $derived(type.startsWith('image/') ? 'image' : type.startsWith('video/') ? 'video' : type.startsWith('audio/') ? 'audio' : 'file')

  let url = $state('')
  let gone = $state(false)
  let loading = $state<number | null>(null)
  const ratio = $derived(file.width && file.height ? Math.min(2.2, Math.max(0.6, file.width / file.height)) : 1.4)

  async function load() {
    if (url) return url
    loading = 0
    gone = false
    try {
      return (url = await app.fileUrl(file, (part) => (loading = part)))
    } catch {
      gone = true
      return ''
    } finally {
      loading = null
    }
  }
  // Pictures load on their own, except from people not accepted yet and when they are unusually large.
  $effect(() => {
    if (kind === 'image' && auto && file.size < 25 * 1024 * 1024) void load()
  })

  async function save() {
    loading = 0
    try {
      saveFile(await app.fileBytes(file, (part) => (loading = part)), file.name)
    } catch {
      gone = true
    }
    loading = null
  }

  let audio: HTMLAudioElement | undefined
  let playing = $state(false)
  let at = $state(0)
  let speed = $state(1)
  const total = $derived(file.duration || 1)
  const bars = $derived(file.wave ?? Array.from({ length: 40 }, (_, i) => 8 + ((i * 7) % 9)))
  async function toggle() {
    const source = await load()
    if (!source) return
    if (!audio) {
      audio = new Audio(source)
      audio.ontimeupdate = () => (at = audio!.currentTime)
      audio.onended = () => { playing = false; at = 0 }
      audio.onpause = () => (playing = false)
      audio.onplay = () => (playing = true)
    }
    audio.playbackRate = speed
    playing ? audio.pause() : await audio.play().catch(() => (gone = true))
  }
  function seek(event: MouseEvent) {
    const box = (event.currentTarget as Element).getBoundingClientRect()
    const position = ((event.clientX - box.left) / box.width) * total
    if (audio) audio.currentTime = position
    at = position
  }
  $effect(() => () => audio?.pause())
</script>

{#if kind === 'image' || kind === 'video'}
  <button class="visual" style:aspect-ratio={ratio} style:--w="{Math.round(Math.min(380, 340 * ratio))}px" onclick={() => (gone ? load() : onview(file))} aria-label={t(kind === 'image' ? 'photo' : 'video')}>
    {#if file.preview}<img class="blur" src="data:image/webp;base64,{file.preview.replaceAll('-', '+').replaceAll('_', '/')}" alt="" />{/if}
    {#if kind === 'image' && url}<img class="full" src={url} alt="" draggable="false" />{/if}
    {#if kind === 'video'}<span class="play"><Icon name="play" /></span><span class="mono length">{formatClock(file.duration ?? 0)}</span>{/if}
    {#if loading !== null}<span class="progress"><Strands level={0.7} height={20} /></span>{/if}
    {#if gone}<span class="gone">{t('fileGone')}</span>{/if}
  </button>
{:else if kind === 'audio'}
  <div class={['audio', { own }]}>
    <button class="icon" onclick={toggle} aria-label={t('voiceMessage')}><Icon name={playing ? 'pause' : 'play'} size={20} /></button>
    <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
    <div class="wave" onclick={seek}>{#each bars as bar, i}<i class={{ past: i / bars.length < at / total && at > 0 }} style:height="{12 + (bar / 31) * 88}%"></i>{/each}</div>
    <button class="mono time" onclick={() => { speed = speed === 2 ? 1 : speed + 0.5; if (audio) audio.playbackRate = speed }}>{gone ? t('fileGone') : playing && speed !== 1 ? `${speed}×` : formatClock(at || file.duration || 0)}</button>
  </div>
{:else}
  <button class="file" onclick={save}>
    <Icon name={loading === null ? 'file' : 'download'} size={26} />
    <span><b class="ellipsis">{file.name}</b><span class="mono">{gone ? t('fileGone') : loading === null ? formatSize(file.size, app.language) : `${Math.round(loading * 100)}%`}</span></span>
  </button>
{/if}

<style>
  .visual { position: relative; display: block; width: var(--w); max-width: 100%; overflow: hidden; border-radius: calc(var(--r-bubble) - 4px); background: #20211E; color: #ECEBE6; }
  img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }
  .blur { filter: blur(14px); transform: scale(1.15); } .full { animation: appear 350ms ease-out; }
  .play { position: absolute; inset: 0; margin: auto; width: 56px; height: 56px; border-radius: 50%; display: grid; place-items: center; background: #ECEBE6; color: #131412; }
  .length { position: absolute; left: 8px; bottom: 8px; font-size: 11px; padding: 1px 6px; background: #131412; }
  .progress { position: absolute; inset: auto 0 10px; }
  .gone { position: absolute; inset: 0; display: grid; place-items: center; background: rgb(19 20 18 / .6); }
  .audio { display: flex; align-items: center; gap: 8px; width: 270px; max-width: 100%; margin-left: -8px; }
  .icon:hover { background: none !important; }
  .wave { flex: 1; min-width: 0; height: 34px; display: flex; align-items: center; gap: 2px; cursor: pointer; }
  .wave i { flex: 1; background: currentColor; opacity: .35; transition: opacity 120ms; } .wave .past { opacity: 1; background: var(--red); } .own .wave .past { background: var(--yellow); }
  .time { font-size: 11px; min-width: 34px; min-height: 34px; text-align: right; }
  .file { display: flex; align-items: center; gap: 12px; max-width: 100%; padding: 4px 2px; min-height: 44px; }
  .file > span { min-width: 0; } .file b { display: block; max-width: 230px; font-weight: 600; } .file .mono { font-size: 11px; opacity: .75; }
  @keyframes appear { from { opacity: 0; } }
</style>
