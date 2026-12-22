<!-- The voice room: a full scene, or a slim bar while you look at something else. -->
<script lang="ts">
  import { fly, slide } from 'svelte/transition'
  import { quintOut } from 'svelte/easing'
  import { app, t } from '../lib/app.svelte.ts'
  import { formatClock } from '../lib/format.ts'
  import { sweep } from '../lib/wave.ts'
  import Avatar from './Avatar.svelte'
  import Icon from './Icon.svelte'
  import Strands from './Strands.svelte'

  const voice = $derived(app.voice)
  const chat = $derived(app.chats.find((candidate) => candidate.id === voice?.chat))
  let full = $state(false)
  let now = $state(Date.now())
  $effect(() => {
    if (!voice?.chat) return
    const timer = setInterval(() => (now = Date.now()), 500)
    return () => clearInterval(timer)
  })
  // Opens when a call begins, closes when it ends.
  $effect(() => {
    full = !!voice?.chat
  })

  const people = $derived(voice?.participants ?? [])
  const loudest = $derived(Math.max(voice?.level ?? 0, ...people.map((person) => person.level), 0))
  const speaker = $derived(people.reduce<(typeof people)[number] | null>((top, person) => (person.level > Math.max(0.08, top?.level ?? 0) ? person : top), null))
  const phase = $derived(
    voice?.ringing ? t('calling') : voice?.joining || people.some((person) => !person.connected) ? t('connecting') : people.length ? t('connected') : t('aloneInRoom'),
  )
  const time = $derived(voice?.startedAt ? formatClock((now - voice.startedAt) / 1000) : '')
</script>

{#if voice?.chat && chat}
  {#if full}
    <div class="room" role="dialog" aria-label={t('voiceRoom')} in:fly={{ y: 60, duration: 420, easing: quintOut }} out:fly={{ y: 60, duration: 220 }}>
      <header><span class="label live"><i class={{ on: people.some((person) => person.connected) }}></i>{phase}{#if time}<span class="mono">{time}</span>{/if}</span>
        <button class="icon" onclick={() => sweep(() => (full = false))} aria-label={t('close')}><Icon name="down" /></button></header>
      <h1>{app.chatName(chat)}</h1>
      <div class="tiles" data-count={Math.min(people.length + 1, 5)}>
        {#each people as person (person.device)}
          <div class={['tile', { waiting: !person.connected }]} in:fly={{ y: 20, duration: 400 }}><Avatar id={person.account} name={app.name(person.account)} image={app.avatar(person.account)} size={84} ring={person.level} /><b class="ellipsis">{app.name(person.account)}</b>{#if person.muted}<span class="off"><Icon name="micoff" size={16} /></span>{/if}</div>
        {/each}
        <div class="tile"><Avatar id={app.me} name={app.vault.profile.name} image={app.vault.profile.avatar} size={84} ring={voice.level} /><b>{t('you')}</b>{#if voice.muted}<span class="off"><Icon name="micoff" size={16} /></span>{/if}</div>
      </div>
      <div class="sea"><Strands height={90} weight={6} level={voice.ringing ? 0.4 : Math.min(1, 0.06 + loudest)} speed={1.4} /></div>
      <p class="label speaking" aria-live="off">{speaker ? t('isSpeaking', { name: app.name(speaker.account) }) : ' '}</p>
      <footer><button class={['btn', { primary: voice.muted }]} aria-pressed={voice.muted} onclick={() => voice!.setMuted(!voice!.muted)}><Icon name={voice.muted ? 'micoff' : 'mic'} size={20} />{t(voice.muted ? 'unmuteMic' : 'muteMic')}</button>
        <button class="btn danger" onclick={() => voice!.leave()}>{t(chat.kind === 'group' ? 'leave' : 'hangUp')}</button></footer>
      <div class="stripe"></div>
    </div>
  {:else}
    <div class="slim" transition:slide={{ duration: 250 }}>
      <button class="main" onclick={() => sweep(() => (full = true))}><span class="wave"><Strands height={26} level={Math.min(1, 0.08 + loudest)} /></span><b class="ellipsis">{app.chatName(chat)}</b><span class="mono">{time || phase}</span></button>
      <button class="icon" onclick={() => voice!.setMuted(!voice!.muted)} aria-label={t(voice.muted ? 'unmuteMic' : 'muteMic')}><Icon name={voice.muted ? 'micoff' : 'mic'} size={20} /></button>
      <button class="icon end" onclick={() => voice!.leave()} aria-label={t('leave')}><Icon name="close" size={20} /></button>
    </div>
  {/if}
{/if}

<style>
  .room { position: absolute; inset: 0; z-index: 20; background: var(--paper); display: flex; flex-direction: column; padding-top: max(env(safe-area-inset-top), var(--bar, 0px)); }
  header { display: flex; justify-content: space-between; align-items: center; padding: 14px 20px 0 24px; min-height: 58px; }
  .live { display: flex; gap: 10px; align-items: center; } .live i { width: 9px; height: 9px; border-radius: 50%; background: var(--yellow); } .live .on { background: var(--green); }
  h1 { font-size: clamp(2rem, 7vw, 4rem); letter-spacing: -.04em; line-height: 1; padding: 8px 24px 20px; overflow-wrap: anywhere; }
  .tiles { flex: 1; min-height: 0; display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 1px; background: var(--line); border-block: 1px solid var(--line); overflow: auto; }
  @media (min-width: 760px) { .tiles { grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); } }
  @media (max-width: 759px) { .tiles[data-count='1'], .tiles[data-count='2'] { grid-template-columns: 1fr; } }
  .tile { position: relative; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 16px; background: var(--paper); padding: 24px 12px; min-height: 160px; transition: opacity 300ms; } .tile b { max-width: 100%; } .waiting { opacity: .45; }
  .off { position: absolute; top: 14px; right: 14px; color: var(--red); }
  .speaking { text-align: center; min-height: 15px; } footer { display: flex; justify-content: center; gap: 12px; padding: 18px 20px max(22px, env(safe-area-inset-bottom)); } footer .btn { min-width: 140px; min-height: 52px; }
  .slim { display: flex; align-items: center; gap: 4px; padding: 6px 12px max(6px, env(safe-area-inset-bottom)) 20px; background: var(--ink); color: var(--paper); z-index: 10; } .main { flex: 1; min-width: 0; display: flex; align-items: center; gap: 14px; min-height: 44px; } .wave { width: 80px; flex: none; } .slim .mono { font-size: 12px; margin-left: auto; }
  .slim .icon:hover { background: var(--ink-2); } .end { color: var(--red); }
</style>
