<script lang="ts">
  import { fly } from 'svelte/transition'
  import { quintOut } from 'svelte/easing'
  import { app, t } from '../lib/app.svelte.ts'
  import Avatar from './Avatar.svelte'
  import Strands from './Strands.svelte'
  const chat = $derived(app.chats.find((candidate) => candidate.id === app.incoming?.chat))
</script>

{#if app.incoming && chat}
  <div class="call" role="alertdialog" aria-label={t('incomingCall')} transition:fly={{ y: -120, duration: 480, easing: quintOut }}>
    <div class="who"><Avatar id={chat.peer ?? chat.id} name={app.chatName(chat)} image={app.chatAvatar(chat)} size={56} /><div><p class="label">{t('incomingCall')}</p><h2 class="title ellipsis">{app.chatName(chat)}</h2></div></div>
    <Strands level={0.8} height={36} weight={3} speed={1.5} />
    <div class="choices"><button class="btn" onclick={() => app.declineCall()}>{t('decline')}</button><button class="btn primary" onclick={() => app.answer()}>{t('answer')}</button></div>
  </div>
{/if}

<style>
  .call { position: absolute; z-index: 30; top: max(16px, env(safe-area-inset-top)); left: 50%; translate: -50% 0; width: min(400px, calc(100% - 24px)); padding: 18px; background: var(--paper); border: 1px solid var(--ink); border-radius: var(--r); box-shadow: 0 34px 60px -26px rgb(0 0 0 / .6); }
  .who { display: flex; gap: 14px; align-items: center; } .who > div { min-width: 0; } .choices { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; margin-top: 8px; }
</style>
