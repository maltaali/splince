<script lang="ts">
  import { slide } from 'svelte/transition'
  import { formatId, parseId } from '../core/identity.ts'
  import { app, t } from '../lib/app.svelte.ts'
  import Code from './Code.svelte'
  import Icon from './Icon.svelte'
  import People from './People.svelte'
  import Avatar from './Avatar.svelte'
  import Scanner from './Scanner.svelte'
  import Sheet from './Sheet.svelte'

  let input = $state(location.hash.startsWith('#add/') ? decodeURIComponent(location.hash.slice(5)) : '')
  let scanning = $state(false)
  let grouping = $state(false)
  let name = $state('')
  let chosen = $state.raw<string[]>([])
  let busy = $state(false)
  const found = $derived(parseId(input))
  const wrong = $derived(!found && input.replace(/[\s-]/g, '').length >= 25)

  if (location.hash.startsWith('#add/')) history.replaceState(null, '', location.pathname)

  async function share() {
    const text = t('inviteText', { link: app.shareLink() })
    if (navigator.share) await navigator.share({ text }).catch(() => {})
    else {
      await navigator.clipboard.writeText(text)
      app.say(t('copied'))
    }
  }
  async function create() {
    busy = true
    const id = await app.attempt(() => app.session!.engine.createGroup(name.trim(), '', chosen))
    busy = false
    if (id) await app.show(id)
  }
</script>

<div class="panel">
  <header><button class="icon" onclick={() => (grouping ? (grouping = false) : (app.panel = 'none'))} aria-label={t('back')}><Icon name="back" /></button><h1>{t(grouping ? 'newGroup' : 'newChat')}</h1></header>
  {#if grouping}
    <div class="scroll body">
      <input class="field" bind:value={name} maxlength="60" placeholder={t('groupName')} aria-label={t('groupName')} />
      <h2 class="label">{t('choosePeople')}</h2>
      <People bind:chosen />
    </div>
    <footer><button class="btn primary wide" disabled={!name.trim() || busy} onclick={create}>{t('createGroup')}</button></footer>
  {:else}
    <div class="scroll body">
      <form onsubmit={(event) => { event.preventDefault(); if (found) void app.startChat(found) }}>
        <div class="entry"><input class="field" bind:value={input} placeholder={t('enterId')} aria-label={t('enterId')} autocapitalize="characters" autocomplete="off" spellcheck="false" /><button type="button" class="icon" onclick={() => (scanning = true)} aria-label={t('scan')}><Icon name="code" /></button></div>
        {#if wrong}<p class="error" transition:slide={{ duration: 150 }}>{t('invalidId')}</p>{/if}
        {#if found}<button class="btn primary wide" transition:slide={{ duration: 200 }}>{t('openChat')}</button>{/if}
      </form>
      <button class="row" onclick={() => (grouping = true)}><Icon name="people" /><span class="grow">{t('newGroup')}</span><Icon name="right" size={18} /></button>
      <button class="row" onclick={() => app.startChat(app.me)}><Icon name="edit" /><span class="grow">{t('self')}</span><Icon name="right" size={18} /></button>
      <section>
        <h2 class="label">{t('yourId')}</h2>
        <div class="mine"><Code text={app.shareLink()} size={148} /><div>
          <p class="mono selectable">{#each formatId(app.me).split('-') as part}<span>{part}</span>{/each}</p>
          <button class="btn small" onclick={async () => { await navigator.clipboard.writeText(formatId(app.me)); app.say(t('copied')) }}>{t('copy')}</button>
          <button class="btn small primary" onclick={share}>{t('shareId')}</button></div></div>
      </section>
      <h2 class="label">{t('contacts')}</h2>
      {#each app.people as person (person)}
        <button class="row" onclick={() => app.startChat(person)}><Avatar id={person} name={app.name(person)} image={app.avatar(person)} size={38} /><span class="grow ellipsis">{app.name(person)}</span></button>
      {:else}<p class="muted">{t('noContacts')}</p>{/each}
    </div>
  {/if}
</div>
{#if scanning}<Sheet title={t('scan')} onclose={() => (scanning = false)}><Scanner onscan={(text) => { scanning = false; input = text; const id = parseId(text); if (id) void app.startChat(id) }} /></Sheet>{/if}

<style>
  .panel { height: 100%; display: flex; flex-direction: column; }
  header { display: flex; align-items: center; gap: 6px; padding: 14px 20px 10px 10px; min-height: 64px; } h1 { font-size: 28px; letter-spacing: -.035em; line-height: 1; }
  .body { flex: 1; min-height: 0; padding: 6px 20px 32px; }
  form { display: flex; flex-direction: column; gap: 10px; margin-bottom: 8px; } .entry { display: flex; gap: 4px; align-items: center; }
  .error { color: var(--red); font-size: 14px; }
  h2.label { margin: 26px 0 10px; }
  .mine { display: flex; gap: 18px; align-items: center; } .mine > div { display: flex; flex-direction: column; align-items: flex-start; gap: 8px; } .mine p { font-size: 13px; line-height: 1.5; } .mine p span { display: block; }
  footer { padding: 12px 20px max(16px, env(safe-area-inset-bottom)); border-top: 1px solid var(--line); }
</style>
