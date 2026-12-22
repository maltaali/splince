<script lang="ts">
  import { cubicOut } from 'svelte/easing'
  import { fly } from 'svelte/transition'
  import { app, t } from '../lib/app.svelte.ts'
  import ChatList from './ChatList.svelte'
  import Conversation from './Conversation.svelte'
  import Details from './Details.svelte'
  import IncomingCall from './IncomingCall.svelte'
  import Lock from './Lock.svelte'
  import Mark from './Mark.svelte'
  import NewChat from './NewChat.svelte'
  import Settings from './Settings.svelte'
  import Strands from './Strands.svelte'
  import VoiceBar from './VoiceBar.svelte'
  import Welcome from './Welcome.svelte'
  import Broken from './Broken.svelte'
  import WhatsNew from './WhatsNew.svelte'

  const desktop = window.splinceDesktop?.platform
  const slide = (_: Element, { from }: { from: number }) => ({
    duration: 380, easing: cubicOut, css: (x: number) => `transform: translateX(${(1 - x) * from}%)`,
  })

  function shortcut(event: KeyboardEvent) {
    if (app.phase !== 'ready') return
    const command = event.metaKey || event.ctrlKey
    if (command && event.key === 'k') {
      event.preventDefault()
      document.querySelector<HTMLInputElement>('#search')?.focus()
    } else if (command && event.key === 'n') {
      event.preventDefault()
      app.panel = 'new'
    } else if (command && event.key === ',') {
      event.preventDefault()
      app.panel = 'settings'
    } else if (command && event.shiftKey && event.key.toLowerCase() === 'l') app.lock()
    else if (event.key === 'Escape' && !event.defaultPrevented && !document.querySelector('dialog[open]')) {
      if (app.panel !== 'none') app.panel = 'none'
      else if (app.open) app.close()
    }
  }
</script>

<svelte:window onkeydown={shortcut} />

<div class={['root', { desktop: !!desktop, mac: desktop === 'darwin' }]}>
  {#if desktop}<div class="titlebar"></div>{/if}
  {#if app.phase === 'loading'}
    <div class="splash"><Mark size={72} draw /></div>
  {:else if app.phase === 'failed'}
    <Broken />
  {:else if app.phase === 'welcome'}
    <Welcome />
  {:else if app.phase === 'locked'}
    <Lock />
  {:else}
    <div class={['frame', { chatting: !!app.open }]}>
      <aside>
        <div class={['base', { covered: app.panel === 'new' || app.panel === 'settings' }]}><ChatList /></div>
        {#if app.panel === 'new'}<section transition:slide={{ from: -100 }}><NewChat /></section>
        {:else if app.panel === 'settings'}<section transition:slide={{ from: -100 }}><Settings /></section>{/if}
      </aside>
      <main>
        {#if app.open}
          {#key app.open}<div class="chat" in:slide={{ from: innerWidth < 820 ? 100 : 0 }}><Conversation /></div>{/key}
        {:else}
          <div class="empty">
            <Strands height={160} level={0.45} weight={7} speed={0.5} />
            <p class="label">{t('pickChat')}</p>
          </div>
        {/if}
      </main>
      {#if app.panel === 'details' && app.current}
        <section class="details" transition:slide={{ from: 100 }}><Details /></section>
      {/if}
    </div>
    <VoiceBar />
    <IncomingCall />
    {#if app.notes.length}<WhatsNew list={app.notes} onclose={() => app.closeNotes()} />{/if}
  {/if}
  {#if app.toast}
    {#key app.toast.id}
      <div class="toast" role="status" in:fly={{ y: 24, duration: 300 }} out:fly={{ y: 24, duration: 200 }}>{app.toast.text}</div>
    {/key}
  {/if}
</div>

<style>
  .root { height: 100%; display: flex; flex-direction: column; padding: env(safe-area-inset-top) env(safe-area-inset-right) 0 env(safe-area-inset-left); position: relative; overflow: hidden; }
  .desktop { --bar: 40px; }
  .titlebar { height: 40px; flex: none; -webkit-app-region: drag; }
  .splash { flex: 1; display: grid; place-items: center; }
  .frame { flex: 1; min-height: 0; display: grid; grid-template-columns: minmax(300px, 380px) minmax(0, 1fr); position: relative; }
  aside { position: relative; overflow: hidden; border-right: 1px solid var(--line); min-width: 0; }
  .base { height: 100%; transition: transform 380ms cubic-bezier(.33, 1, .68, 1); }
  .covered { transform: translateX(18%); }
  section { position: absolute; inset: 0; background: var(--paper); z-index: 2; }
  main { position: relative; min-width: 0; overflow: hidden; }
  .chat { position: absolute; inset: 0; background: var(--paper); }
  .details { inset: 0 0 0 auto; width: 360px; border-left: 1px solid var(--line); z-index: 4; }
  .empty { height: 100%; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: var(--s5); }
  .toast { position: absolute; left: 50%; translate: -50% 0; bottom: calc(96px + env(safe-area-inset-bottom)); max-width: min(420px, calc(100% - 32px)); width: max-content; padding: 12px 20px; background: var(--ink); color: var(--paper); border-radius: var(--r); font-weight: 500; font-size: 14px; z-index: 50; border-bottom: 3px solid var(--yellow); }
  @media (min-width: 1240px) { .frame:has(.details) main { margin-right: 360px; } }
  @media (max-width: 819px) {
    .frame { grid-template-columns: 100%; }
    aside { border: 0; }
    main { position: absolute; inset: 0; pointer-events: none; }
    .chatting main { pointer-events: auto; z-index: 3; }
    .empty { display: none; }
    .chatting aside .base { transform: translateX(-18%); }
    .details { width: 100%; border: 0; }
  }
</style>
