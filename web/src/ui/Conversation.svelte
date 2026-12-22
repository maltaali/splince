<script lang="ts">
  import { quintOut } from 'svelte/easing'
  import { fade, slide } from 'svelte/transition'
  import type { FileRef, Mentions, Message } from '../core/model.ts'
  import { app, type Extra, t } from '../lib/app.svelte.ts'
  import { formatDay } from '../lib/format.ts'
  import type { Prepared } from '../lib/media.ts'
  import { formatId } from '../core/identity.ts'
  import Avatar from './Avatar.svelte'
  import Composer from './Composer.svelte'
  import Forward from './Forward.svelte'
  import Icon from './Icon.svelte'
  import MediaViewer from './MediaViewer.svelte'
  import MessageRow from './MessageRow.svelte'
  import Sheet from './Sheet.svelte'
  import Strands from './Strands.svelte'

  const RUN = 5 * 60_000
  const id = app.open!
  const chat = $derived(app.chats.find((candidate) => candidate.id === id))
  const messages = $derived(app.open === id ? app.messages : [])
  const readMark = app.readMark
  const openedAt = Date.now()

  let scroller = $state<HTMLElement>()
  let composer = $state<{ focus(): void; addFiles(files: File[]): void }>()
  let reply = $state.raw<Message | null>(null)
  let editing = $state.raw<Message | null>(null)
  let deleting = $state.raw<Message | null>(null)
  let viewing = $state.raw<{ file: FileRef; once?: string } | null>(null)
  let forwarding = $state.raw<Message | null>(null)
  let away = $state(false)
  /** At the very end, new content must push the rest up; anywhere else it must not move anything. */
  let pinned = $state(true)
  let dragging = $state(false)

  const typing = $derived(app.typing.get(id) ?? [])
  const blocked = $derived(!!chat?.peer && app.vault.contact(chat.peer).blocked)
  const uploads = $derived(Object.entries(app.uploads).filter(([key]) => key.startsWith(`${id}/`)))
  const inVoice = $derived(chat ? app.inVoice(chat) : [])
  const firstUnread = $derived(
    readMark ? messages.find((message) => message.ts > readMark && message.ts < openedAt && message.sender !== app.me && message.body.t !== 'notice')?.id : undefined,
  )
  const subtitle = $derived.by(() => {
    if (!chat) return ''
    if (typing.length) return typing.length > 1 ? t('typingMany', { n: typing.length }) : chat.kind === 'group' ? `${app.name(typing[0])} ${t('typing')}` : t('typing')
    if (inVoice.length) return t('inRoom', { n: inVoice.length })
    if (chat.kind === 'group') return chat.accounts.map(app.name).join(', ')
    return (chat.peer && app.profiles[chat.peer]?.bio) || ''
  })

  $effect(() => {
    if (chat) void app.loadMembers(chat)
  })

  const startsRun = (message: Message, previous?: Message) =>
    !previous || previous.sender !== message.sender || message.ts - previous.ts > RUN
    || previous.body.t === 'notice' || previous.body.t === 'call' || newDay(message, previous)
  const newDay = (message: Message, previous?: Message) =>
    !previous || new Date(previous.ts).toDateString() !== new Date(message.ts).toDateString()

  function onscroll() {
    if (!scroller) return
    const up = -scroller.scrollTop
    away = up > 300
    pinned = up < 4
    if (scroller.scrollHeight - scroller.clientHeight - up < 600) void app.loadEarlier()
  }
  const toEnd = (behavior: ScrollBehavior = 'smooth') => scroller?.scrollTo({ top: 0, behavior })

  async function jump(target: string) {
    for (let tries = 0; tries < 20 && !messages.some((message) => message.id === target) && app.hasMore; tries++) await app.loadEarlier()
    await new Promise(requestAnimationFrame)
    const element = document.getElementById(`m-${target}`)
    element?.scrollIntoView({ block: 'center', behavior: 'smooth' })
    element?.classList.remove('flash')
    void element?.offsetWidth
    element?.classList.add('flash')
  }

  async function send(text: string, files: Prepared[], more: Extra) {
    const extra = { ...more, ...(reply ? { reply: reply.id } : {}) }
    reply = null
    toEnd()
    if (files.length) return app.sendFiles(id, files, text, extra)
    await app.attempt(() => app.session!.engine.send(id, { text, ...extra, once: undefined }))
  }
  async function saveEdit(text: string, mentions?: Mentions) {
    const target = editing!
    editing = null
    if ('text' in target.body && target.body.text !== text) await app.attempt(() => app.session!.engine.edit(target.id, text, mentions))
  }
  function editLast() {
    const last = messages.findLast((message) => message.sender === app.me && message.body.t === 'text')
    if (last?.state === 'sent') editing = last
  }
  const remove = (everyone: boolean) => {
    const target = deleting!
    deleting = null
    void app.attempt(() => app.session!.engine.remove([target.id], everyone))
  }
  const grow = (_: Element, fresh: boolean) => ({ duration: fresh ? 380 : 0, easing: quintOut, css: (x: number) => `opacity:${x};transform:translateY(${(1 - x) * 22}px)` })
</script>

{#if chat}
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div class="conversation"
    ondragover={(event) => { if (chat.state === 'active') { event.preventDefault(); dragging = true } }}
    ondragleave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node)) dragging = false }}
    ondrop={(event) => { event.preventDefault(); dragging = false; composer?.addFiles([...(event.dataTransfer?.files ?? [])]) }}>
    <header>
      <button class="icon back" onclick={() => app.close()} aria-label={t('back')}><Icon name="back" /></button>
      <button class="who" onclick={() => (app.panel = app.panel === 'details' ? 'none' : 'details')} aria-label={t('details')}>
        {#if chat.kind === 'self'}<span class="self"><Icon name="edit" size={18} /></span>{:else}<Avatar id={chat.peer ?? chat.id} name={app.chatName(chat)} image={app.chatAvatar(chat)} size={38} />{/if}
        <span class="names"><b class="ellipsis">{app.chatName(chat)}</b>{#if subtitle}<span class={['muted ellipsis', { live: typing.length || inVoice.length }]}>{subtitle}</span>{/if}</span>
      </button>
      {#if chat.state === 'active' && chat.kind !== 'self' && !blocked && app.voice?.chat !== id}
        {#if chat.kind === 'group' || inVoice.length}
          <button class={['btn small voice', { primary: inVoice.length }]} onclick={() => app.joinVoice(id)} aria-label={t('voiceRoom')}><Icon name="voice" size={18} /><span>{t(inVoice.length ? 'joinRoom' : 'voiceRoom')}</span></button>
        {:else}<button class="icon" onclick={() => app.joinVoice(id, true)} aria-label={t('call')}><Icon name="call" /></button>{/if}
      {/if}
    </header>
    <div class="thread"><Strands level={typing.length ? 0.85 : 0} height={18} speed={1.8} /></div>

    <div class="scroll messages" bind:this={scroller} {onscroll} style:overflow-anchor={pinned ? 'none' : 'auto'}>
      <div class="inner" role="log" aria-label={app.chatName(chat)}>
        {#if !app.hasMore}
          <div class="origin">
            {#if chat.kind !== 'self'}<Avatar id={chat.peer ?? chat.id} name={app.chatName(chat)} image={app.chatAvatar(chat)} size={84} />{/if}
            <h2 class="title">{app.chatName(chat)}</h2>
            {#if chat.peer}<p class="mono id selectable">{formatId(chat.peer)}</p>{/if}
            <p class="lock"><Icon name="lock" size={15} />{t('encrypted')}</p>
          </div>
        {/if}
        {#each messages as message, index (message.id)}
          {const previous = $derived(messages[index - 1])}
          {const next = $derived(messages[index + 1])}
          <div in:grow={message.ts > openedAt} out:slide={{ duration: 260 }}>
            {#if newDay(message, previous)}<p class="label day"><span>{formatDay(message.ts, app.language)}</span></p>{/if}
            {#if message.id === firstUnread}<p class="label unread"><span>{t('unreadMessages')}</span></p>{/if}
            <MessageRow {message} {chat} first={startsRun(message, previous)} last={!next || startsRun(next, message)} final={!next}
              onreply={() => { reply = message; editing = null; composer?.focus() }} onedit={() => { editing = message; reply = null }}
              ondelete={() => (deleting = message)} onjump={jump} onview={(file, once) => (viewing = { file, ...(once ? { once } : {}) })} onforward={() => (forwarding = message)} />
          </div>
        {:else}<p class="muted hello">{chat.state === 'active' && chat.kind !== 'self' ? t('firstMessage') : ''}</p>{/each}
        {#each uploads as [key, part] (key)}
          <div class="upload" transition:slide={{ duration: 200 }}><Strands level={0.8} height={22} /><span class="mono">{Math.round(part * 100)}%</span></div>
        {/each}
      </div>
    </div>
    {#if away}<button class="icon end" transition:fade={{ duration: 150 }} onclick={() => toEnd()} aria-label={t('unreadMessages')}><Icon name="down" size={18} />{#if chat.unread}<i></i>{/if}</button>{/if}

    {#if chat.state === 'request'}
      <div class="gate">
        <b>{t(chat.kind === 'group' ? 'requestGroup' : 'requestDirect', { name: app.name(chat.invitedBy ?? chat.peer ?? '') })}</b>
        <p class="muted">{t('requestNote')}</p>
        <div class="choices">
          <button class="btn" onclick={() => app.attempt(async () => { const from = chat.invitedBy ?? chat.peer; if (from) await app.session!.engine.setContact(from, { blocked: true }); await app.session!.engine.deleteChat(id, true) })}>{t('block')}</button>
          <button class="btn" onclick={() => app.attempt(() => app.session!.engine.deleteChat(id, true))}>{t('delete')}</button>
          <button class="btn primary" onclick={() => app.attempt(() => app.session!.engine.acceptRequest(id))}>{t('accept')}</button>
        </div>
      </div>
    {:else if chat.state === 'left'}<div class="gate"><p class="muted">{t('leftNote')}</p></div>
    {:else if blocked}<div class="gate"><p class="muted">{t('blockedNote')}</p><button class="btn" onclick={() => app.session!.engine.setContact(chat.peer!, { blocked: false })}>{t('unblock')}</button></div>
    {:else}
      <Composer bind:this={composer} chat={id} {reply} {editing} onsend={send} onedit={saveEdit} oncancel={() => { reply = null; editing = null }} oneditlast={editLast} />
    {/if}
    {#if dragging}<div class="drop" transition:fade={{ duration: 120 }}><Strands height={120} level={0.8} weight={8} /><h2>{t('dropFiles')}</h2></div>{/if}
  </div>
{/if}

{#if deleting}
  {const mine = $derived(deleting.sender === app.me && deleting.state === 'sent' && deleting.body.t !== 'deleted' && deleting.body.t !== 'call' && chat?.kind !== 'self')}
  <Sheet title={t('deleteMessage')} onclose={() => (deleting = null)}>
    <div class="stack">
      {#if mine}<p class="muted">{t('deleteMessageNote')}</p><button class="btn danger wide" onclick={() => remove(true)}>{t('deleteForAll')}</button>{/if}
      <button class="btn wide" onclick={() => remove(false)}>{t('deleteForMe')}</button>
    </div>
  </Sheet>
{/if}
{#if viewing}<MediaViewer {...viewing} onclose={() => (viewing = null)} />{/if}
{#if forwarding}<Forward message={forwarding} onclose={() => (forwarding = null)} />{/if}

<style>
  .conversation { height: 100%; display: flex; flex-direction: column; position: relative; }
  header { display: flex; align-items: center; gap: 4px; padding: 10px 14px 8px 20px; min-height: 64px; }
  .back { display: none; margin-left: -12px; }
  .who { flex: 1; min-width: 0; display: flex; align-items: center; gap: 12px; min-height: 44px; }
  .names { min-width: 0; display: flex; flex-direction: column; line-height: 1.3; } .names b { font-size: 16px; } .names .muted { font-size: 13px; }
  .live { color: var(--ink); }
  .self { width: 38px; height: 38px; border-radius: 50%; display: grid; place-items: center; background: var(--ink); color: var(--paper); }
  .thread { height: 6px; margin-bottom: 0; position: relative; z-index: 1; } .thread > :global(div) { position: absolute; top: -6px; }
  .messages { flex: 1; min-height: 0; display: flex; flex-direction: column-reverse; }
  .inner { width: 100%; max-width: 860px; margin: 0 auto auto; padding: 20px 20px 12px; }
  .origin { display: flex; flex-direction: column; align-items: center; gap: 8px; padding: 32px 0 28px; text-align: center; }
  .origin h2 { margin-top: 8px; } .id { font-size: 12px; color: var(--ink-2); }
  .lock { display: flex; gap: 8px; align-items: center; font-size: 13px; color: var(--ink-2); }
  .hello { text-align: center; }
  .day, .unread { display: flex; align-items: center; justify-content: center; padding: 22px 0 14px; }
  .unread { color: var(--red); gap: 12px; } .unread::before, .unread::after { content: ''; flex: 1; height: 1px; background: var(--red); }
  .upload { margin-left: auto; width: 220px; display: grid; grid-template-columns: 1fr auto; gap: 10px; align-items: center; padding: 10px 0; font-size: 12px; }
  .end { position: absolute; right: 18px; bottom: 92px; background: var(--paper); border: 1px solid var(--ink); }
  .end i { position: absolute; top: -2px; right: -2px; width: 12px; height: 12px; border-radius: 50%; background: var(--yellow); }
  .gate { padding: 18px 20px max(18px, env(safe-area-inset-bottom)); border-top: 1px solid var(--line); text-align: center; display: flex; flex-direction: column; align-items: center; gap: 8px; }
  .choices { display: flex; gap: 10px; margin-top: 8px; flex-wrap: wrap; justify-content: center; }
  .drop { position: absolute; inset: 0; background: var(--paper); z-index: 5; display: flex; flex-direction: column; justify-content: center; align-items: center; pointer-events: none; } .drop h2 { font-size: 32px; letter-spacing: -.035em; }
  .stack { display: flex; flex-direction: column; gap: 12px; }
  @media (max-width: 819px) { .back { display: grid; } header { padding-left: 14px; } .inner { padding: 12px 14px; } }
  @media (max-width: 480px) { .voice:not(.primary) { width: 44px; min-height: 44px; border: 0; padding: 0; } .voice:not(.primary) span { display: none; } }
</style>
