<script lang="ts">
  import { flip } from 'svelte/animate'
  import { cubicOut } from 'svelte/easing'
  import { slide } from 'svelte/transition'
  import type { Chat, Message } from '../core/model.ts'
  import { app, t } from '../lib/app.svelte.ts'
  import { formatShort, previewText } from '../lib/format.ts'
  import Avatar from './Avatar.svelte'
  import Icon from './Icon.svelte'
  import Mark from './Mark.svelte'
  import Menu, { type MenuItem } from './Menu.svelte'
  import Sheet from './Sheet.svelte'
  import Strands from './Strands.svelte'

  let query = $state('')
  let archived = $state(false)
  let found = $state.raw<Message[]>([])
  let menu = $state.raw<{ chat: Chat; x: number; y: number } | null>(null)
  let removing = $state.raw<Chat | null>(null)
  let now = $state(Date.now())
  $effect(() => {
    const timer = setInterval(() => (now = Date.now()), 30_000)
    return () => clearInterval(timer)
  })

  const matches = (chat: Chat) => app.chatName(chat).toLocaleLowerCase(app.language).includes(query.trim().toLocaleLowerCase(app.language))
  const visible = $derived(
    app.chats
      .filter((chat) => chat.last || chat.state === 'request' || chat.kind === 'group' || chat.id === app.open)
      .filter((chat) => query.trim() ? matches(chat) : app.vault.chatPrefs(chat.id).archived === archived)
      .filter((chat) => !chat.peer || !app.vault.contact(chat.peer).blocked || !!query),
  )
  const requests = $derived(visible.filter((chat) => chat.state === 'request'))
  const chats = $derived(
    visible.filter((chat) => chat.state !== 'request')
      .sort((a, b) => +app.vault.chatPrefs(b.id).pinned - +app.vault.chatPrefs(a.id).pinned || b.ts - a.ts),
  )
  const archivedCount = $derived(app.chats.filter((chat) => app.vault.chatPrefs(chat.id).archived).length)

  let searchTimer: ReturnType<typeof setTimeout>
  function search() {
    clearTimeout(searchTimer)
    const text = query.trim()
    if (text.length < 2) return void (found = [])
    searchTimer = setTimeout(async () => (found = await app.search(text)), 180)
  }

  const items = (chat: Chat): MenuItem[] => {
    const prefs = app.vault.chatPrefs(chat.id)
    const set = (change: Partial<typeof prefs>) => app.attempt(() => app.session!.engine.setChatPrefs(chat.id, change))
    return [
      { label: t(prefs.pinned ? 'unpin' : 'pin'), icon: 'pin', run: () => set({ pinned: !prefs.pinned }) },
      { label: t(prefs.muted ? 'unmute' : 'mute'), icon: prefs.muted ? 'bell' : 'mute', run: () => set({ muted: !prefs.muted }) },
      ...(chat.unread ? [{ label: t('markRead'), icon: 'check' as const, run: () => app.session!.engine.markRead(chat.id) }] : []),
      { label: t(prefs.archived ? 'unarchive' : 'archive'), icon: 'archive', run: () => set({ archived: !prefs.archived }) },
      { label: t('deleteChat'), icon: 'trash', danger: true, run: () => void (removing = chat) },
    ]
  }

  // The arguments hold on to the chat: what the dialog derives from `removing` is gone once it closes.
  const remove = (chat: Chat, leave: boolean) => {
    removing = null
    void app.deleteChat(chat, leave)
  }

  let press: ReturnType<typeof setTimeout>
  let pressed = false
  const down = (event: PointerEvent, chat: Chat) => {
    pressed = false
    if (event.pointerType === 'mouse') return
    press = setTimeout(() => {
      pressed = true
      navigator.vibrate?.(12)
      menu = { chat, x: event.clientX, y: event.clientY }
    }, 420)
  }
  const up = () => clearTimeout(press)
</script>

{#snippet row(chat: Chat)}
  {const prefs = $derived(app.vault.chatPrefs(chat.id))}
  {const typing = $derived(app.typing.get(chat.id) ?? [])}
  {const voice = $derived(chat.groups.some((group) => app.voice?.rooms.has(group)))}
  <button class={['chat', { active: app.open === chat.id }]}
    onclick={() => !pressed && app.show(chat.id)}
    oncontextmenu={(event) => { event.preventDefault(); if (!pressed) menu = { chat, x: event.clientX, y: event.clientY } }}
    onpointerdown={(event) => down(event, chat)} onpointerup={up} onpointermove={(event) => Math.abs(event.movementY) > 3 && up()} onpointercancel={up}>
    {#if chat.kind === 'self'}<span class="self"><Icon name="edit" /></span>
    {:else}<Avatar id={chat.peer ?? chat.id} name={app.chatName(chat)} image={app.chatAvatar(chat)} />{/if}
    <span class="grow">
      <span class="line"><b class="ellipsis">{app.chatName(chat)}</b>
        {#if prefs.muted}<Icon name="mute" size={14} />{/if}{#if prefs.pinned}<Icon name="pin" size={14} />{/if}
        <span class="label time">{chat.last ? formatShort(chat.ts, app.language, now) : ''}</span></span>
      <span class="line second">
        {#if typing.length}<span class="typing"><Strands level={0.9} height={14} weight={1.5} speed={2} /></span><span class="sr">{t('typing')}</span>
        {:else}<span class={['ellipsis muted', { fresh: chat.unread > 0 }]}>{previewText(chat)}</span>{/if}
        {#if voice}<span class="eq" aria-label={t('voiceRoom')}><i></i><i></i><i></i></span>{/if}
        {#if chat.unread && chat.mentioned}<span class="count at mono" role="img" aria-label={t('mentioned')} title={t('mentioned')}>@</span>{/if}
        {#if chat.unread}<span class={['count mono', { quiet: prefs.muted }]}>{chat.unread > 99 ? '99+' : chat.unread}</span>{/if}
      </span>
    </span>
  </button>
{/snippet}

<div class="list">
  <header>
    {#if archived}
      <button class="icon" onclick={() => (archived = false)} aria-label={t('back')}><Icon name="back" /></button>
      <h1>{t('archived')}</h1>
    {:else}
      <button class="mark" onclick={() => (app.panel = 'settings')} aria-label={t('settings')}><Avatar id={app.me} name={app.vault.profile.name} image={app.vault.profile.avatar} size={36} /></button>
      <h1>{t('chats')}</h1>
      <Mark size={26} />
    {/if}
  </header>
  <div class="status" aria-live="polite">
    <Strands level={app.status === 'online' ? 0 : 0.8} height={app.status === 'online' ? 6 : 16} />
    {#if app.status !== 'online'}<p class="label" transition:slide={{ duration: 200 }}>{t(app.status === 'offline' ? 'offline' : 'connecting')}</p>{/if}
  </div>
  <label class="search"><Icon name="search" size={18} /><span class="sr">{t('search')}</span>
    <input id="search" bind:value={query} oninput={search} placeholder={t('search')} autocomplete="off"
      onkeydown={(event) => { if (event.key === 'Escape') { query = ''; found = []; event.currentTarget.blur(); event.preventDefault() } }} />
    {#if query}<button onclick={() => { query = ''; found = [] }} aria-label={t('close')}><Icon name="close" size={16} /></button>{/if}
  </label>

  <div class="scroll rows">
    {#if app.revoked}<div class="card"><b>{t('revoked')}</b><p>{t('revokedNote')}</p></div>
    {:else if app.updateReady}<div class="card" transition:slide><b>{t('updateReady')}</b><button class="btn small primary" onclick={() => app.update()}>{t('updateNow')}</button></div>
    {:else if !app.settings.phraseSaved && chats.length && !query && !archived}
      <button class="card" onclick={() => (app.panel = 'settings')} transition:slide><span><b>{t('phraseReminder')}</b><p>{t('phraseReminderNote')}</p></span><Icon name="right" size={18} /></button>
    {/if}
    {#if requests.length}<h2 class="label">{t('requests')}</h2>{#each requests as chat (chat.id)}{@render row(chat)}{/each}<hr />{/if}
    {#each chats as chat (chat.id)}<div animate:flip={{ duration: 420, easing: cubicOut }}>{@render row(chat)}</div>{/each}
    {#if found.length}
      <h2 class="label">{t('messagesFound')}</h2>
      {#each found as message (message.id)}
        {const chat = $derived(app.chats.find((candidate) => candidate.id === message.chat))}
        {#if chat && 'text' in message.body}
          <button class="hit" onclick={() => app.show(chat.id)}><span class="label">{app.chatName(chat)} · {formatShort(message.ts, app.language, now)}</span><span class="two">{message.body.text}</span></button>
        {/if}
      {/each}
    {/if}
    {#if query && !visible.length && !found.length}<p class="muted none">{t('noResults')}</p>
    {:else if !query && !visible.length && !archived}
      <div class="quiet-state"><Strands level={0.25} height={70} weight={5} speed={0.5} /><h2>{t('noChats')}</h2><p class="muted">{t('noChatsNote')}</p></div>
    {/if}
    {#if !archived && archivedCount && !query}<button class="row archive" onclick={() => (archived = true)}><Icon name="archive" size={18} /><span class="grow">{t('archived')}</span><span class="mono muted">{archivedCount}</span></button>{/if}
  </div>
  <button class="btn primary new" onclick={() => (app.panel = 'new')}><Icon name="plus" size={18} />{t('newChat')}</button>
</div>

{#if menu}<Menu x={menu.x} y={menu.y} items={items(menu.chat)} onclose={() => (menu = null)} />{/if}
{#if removing}
  {const chat = $derived(removing)}
  {const leaving = $derived(chat.kind === 'group' && chat.state !== 'left')}
  <Sheet title={t(leaving ? 'leaveGroup' : 'deleteChat')} onclose={() => (removing = null)}>
    <p class="muted" style="margin-bottom:24px">{t(leaving ? 'leaveGroupNote' : 'deleteChatNote')}</p>
    <button class="btn danger wide" onclick={() => remove(chat, leaving)}>{t(leaving ? 'leaveGroup' : 'deleteChat')}</button>
  </Sheet>
{/if}

<style>
  .list { height: 100%; display: flex; flex-direction: column; position: relative; }
  header { display: flex; align-items: center; gap: 12px; padding: 14px 20px 10px; min-height: 64px; }
  h1 { flex: 1; font-size: 28px; letter-spacing: -.035em; line-height: 1; }
  .mark { border-radius: 50%; } .mark:active { transform: scale(.94); }
  .status { padding: 0 20px; }
  .search { display: flex; align-items: center; gap: 10px; margin: 8px 20px 10px; padding: 0 12px; height: 42px; border: 1px solid var(--line); border-radius: var(--r); background: var(--surface); color: var(--ink-2); transition: border-color var(--t-fast); }
  .search:focus-within { border-color: var(--ink); }
  .search input { flex: 1; min-width: 0; font-size: 16px; color: var(--ink); } .search input:focus-visible { outline: none; }
  .rows { flex: 1; min-height: 0; padding-bottom: 96px; }
  .chat { position: relative; display: flex; gap: 12px; align-items: center; width: 100%; padding: 11px 20px; touch-action: pan-y; -webkit-touch-callout: none; }
  .chat::before { content: ''; position: absolute; inset: 0 auto 0 0; width: 6px; background: linear-gradient(90deg, var(--red) 0 2px, var(--yellow) 2px 4px, var(--sea) 4px); transform: scaleY(0); transition: transform var(--t-ui); }
  .active::before { transform: none; }
  .active { background: var(--paper-2); }
  @media (hover: hover) { .chat { transition: background var(--t-fast); } .chat:hover { background: var(--paper-2); } }
  .grow { flex: 1; min-width: 0; }
  .line { display: flex; align-items: center; gap: 6px; } .line b { font-weight: 600; }
  .line > :global(svg) { color: var(--ink-2); flex: none; }
  .second { min-height: 22px; font-size: 14px; } .second > .ellipsis { flex: 1; }
  .time { margin-left: auto; white-space: nowrap; }
  .fresh { color: var(--ink); font-weight: 500; }
  .typing { flex: 1; max-width: 90px; margin-right: auto; }
  .count { margin-left: auto; min-width: 22px; padding: 1px 6px; border-radius: var(--pill); background: var(--yellow); color: var(--on-yellow); font-size: 12px; text-align: center; animation: pop .35s cubic-bezier(.34, 1.56, .64, 1); }
  .at + .count { margin-left: 0; }
  .quiet { background: var(--line); color: var(--ink); }
  .self { width: 44px; height: 44px; border-radius: 50%; display: grid; place-items: center; background: var(--ink); color: var(--paper); flex: none; }
  .eq { display: inline-flex; gap: 2px; align-items: center; height: 14px; }
  .eq i { width: 2px; height: 14px; background: var(--yellow); animation: eq .9s ease-in-out infinite alternate; transform: scaleY(.25); } .eq i:nth-child(2) { animation-delay: -.6s; } .eq i:nth-child(3) { animation-delay: -.2s; }
  h2.label { padding: 14px 20px 6px; }
  hr { border: 0; border-top: 1px solid var(--line); margin: 8px 20px; }
  .card { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 6px 12px; width: calc(100% - 40px); margin: 4px 20px 10px; padding: 12px 14px; border: 1px solid var(--line); border-left: 4px solid var(--yellow); background: var(--surface); border-radius: var(--r); }
  button.card { flex-wrap: nowrap; } .card p { font-size: 13px; color: var(--ink-2); }
  .hit { display: block; width: 100%; padding: 10px 20px; border-bottom: 1px solid var(--line); }
  .two { display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; line-clamp: 2; overflow: hidden; margin-top: 3px; }
  .none { padding: 24px 20px; }
  .quiet-state { padding: 12vh 28px 0; } .quiet-state h2 { font-size: 26px; letter-spacing: -.03em; margin: 14px 0 6px; }
  .archive { margin: 0 20px; width: calc(100% - 40px); border: 0; color: var(--ink-2); }
  .new { position: absolute; right: 20px; bottom: max(20px, env(safe-area-inset-bottom)); box-shadow: 0 14px 30px -12px rgb(0 0 0 / .5); }
  @keyframes eq { to { transform: none; } } @keyframes pop { from { transform: scale(0); } }
</style>
