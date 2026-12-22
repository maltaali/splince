<script lang="ts" module>
  export const QUICK = ['❤️', '👍', '😂', '😮', '😢', '🙏']
</script>

<script lang="ts">
  import type { Chat, FileRef, Message } from '../core/model.ts'
  import { app, t } from '../lib/app.svelte.ts'
  import { type Part, splitMentions } from '../lib/mentions.ts'
  import { formatClock, formatTime, noticeText } from '../lib/format.ts'
  import Avatar from './Avatar.svelte'
  import Attachment from './Attachment.svelte'
  import EmojiPicker from './EmojiPicker.svelte'
  import Icon from './Icon.svelte'
  import Menu, { type MenuItem } from './Menu.svelte'
  import Sheet from './Sheet.svelte'
  import Status from './Status.svelte'

  let { message, chat, first, last, final, onreply, onedit, ondelete, onjump, onview, onforward }: {
    message: Message; chat: Chat; first: boolean; last: boolean; final: boolean
    onreply: () => void; onedit: () => void; ondelete: () => void; onjump: (id: string) => void; onview: (file: FileRef, once?: string) => void; onforward: () => void
  } = $props()

  const own = $derived(message.sender === app.me)
  const text = $derived('text' in message.body ? message.body.text : '')
  const files = $derived(message.body.t === 'files' ? message.body.files : [])
  const progress = $derived(own ? app.progress(message, chat) : null)
  const alive = $derived(message.body.t === 'text' || message.body.t === 'files')
  const canAct = $derived(alive && chat.state === 'active' && message.state === 'sent')
  const once = $derived(message.body.t === 'once' ? message.body : null)
  /** The state of a view-once file, or null while it waits to be opened here. */
  const onceState = $derived.by(() => {
    if (!once) return ''
    const others = once.opened.filter((account) => account !== message.sender).length
    if (own) return others ? t('opened') + (chat.kind === 'group' ? ` · ${others}` : '') : message.state === 'sent' ? t('onceSent') : ''
    return once.opened.includes(app.me) ? t('opened') : once.file ? null : t('fileGone')
  })
  let opening = $state<number | null>(null)
  async function open() {
    const file = once?.file
    if (!file || opening !== null) return
    opening = 0
    const url = await app.openOnce(message, (part) => (opening = part))
    opening = null
    if (url) onview(file, url)
  }
  const reactions = $derived(Object.entries(message.reactions).filter(([, who]) => who.length))
  // One to three emoji and nothing else are shown large.
  const jumbo = $derived(message.body.t === 'text' && !message.reply && !message.forwarded && /^(\p{RGI_Emoji}){1,3}$/v.test(text.trim()))
  const media = $derived(files.some((file) => /^(image|video)\//.test(file.mime)))

  let quoted = $state.raw<Message | null | undefined>(undefined)
  $effect(() => {
    if (!message.reply) return
    const local = app.messages.find((candidate) => candidate.id === message.reply)
    if (local) quoted = local
    else void app.session?.db.message(message.reply).then((found) => (quoted = found ?? null))
  })
  const quoteText = $derived(
    !quoted || quoted.body.t === 'deleted' ? t('deleted') : 'text' in quoted.body && quoted.body.text ? quoted.body.text : t('file'),
  )

  /** Splits text at web links. Links open without telling the site where they were clicked. */
  const parts = $derived.by(() => {
    const result: Part[] = []
    let end = 0
    for (const match of text.matchAll(/https?:\/\/[^\s<>"\u202A-\u202E\u2066-\u2069]+[^\s<>".,;:!?)\]'’\u202A-\u202E\u2066-\u2069]/g)) {
      result.push({ text: text.slice(end, match.index) }, { text: match[0], link: true })
      end = match.index + match[0].length
    }
    result.push({ text: text.slice(end) })
    return result.flatMap((part) => (part.link ? [part] : splitMentions(part.text, message.mentions)))
  })

  const react = (emoji: string) => {
    menu = null
    picking = false
    void app.attempt(() => app.session!.engine.react(message.id, message.reactions[emoji]?.includes(app.me) ? '' : emoji))
  }

  let menu = $state.raw<{ x: number; y: number } | null>(null)
  let picking = $state(false)
  const items = $derived<MenuItem[]>([
    ...(canAct ? [{ label: t('reply'), icon: 'reply' as const, run: onreply }] : []),
    ...(alive && message.state === 'sent' ? [{ label: t('forward'), icon: 'forward' as const, run: onforward }] : []),
    ...(text ? [{ label: t('copyText'), icon: 'copy' as const, run: async () => { await navigator.clipboard.writeText(text); app.say(t('copied')) } }] : []),
    ...(canAct && own && text ? [{ label: t('edit'), icon: 'edit' as const, run: onedit }] : []),
    ...(message.state === 'failed' ? [{ label: t('retry'), icon: 'send' as const, run: () => app.session!.engine.retry(message.id) }] : []),
    { label: t('delete'), icon: 'trash', danger: true, run: ondelete },
  ])

  // Touch: hold for the menu, pull right to reply.
  let pull = $state(0)
  let start: { x: number; y: number } | null = null
  let swiping = false
  let held: ReturnType<typeof setTimeout>
  function down(event: PointerEvent) {
    if (event.pointerType === 'mouse' || (event.target as Element).closest('input')) return
    start = { x: event.clientX, y: event.clientY }
    held = setTimeout(() => {
      navigator.vibrate?.(12)
      menu = { x: event.clientX, y: event.clientY }
      cancel()
    }, 420)
  }
  function move(event: PointerEvent) {
    if (!start) return
    const [dx, dy] = [event.clientX - start.x, event.clientY - start.y]
    if (Math.hypot(dx, dy) > 8) clearTimeout(held)
    if (!swiping && Math.abs(dy) > 10) return cancel()
    if (canAct && dx > 12) swiping = true
    if (swiping) {
      const next = Math.min(76, Math.max(0, dx - 12) * 0.7)
      if (next >= 48 && pull < 48) navigator.vibrate?.(8)
      pull = next
    }
  }
  function cancel() {
    clearTimeout(held)
    if (pull >= 48) onreply()
    start = null
    swiping = false
    pull = 0
  }
</script>

{#if message.body.t === 'notice'}
  <p class="notice">{noticeText(message.body.notice)}</p>
{:else}
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div class={['line', { own, first, pulling: pull > 0 }]} id="m-{message.id}" onpointerdown={down} onpointermove={move} onpointerup={cancel} onpointercancel={() => { pull = 0; cancel() }}
    oncontextmenu={(event) => { if (!(event.target as Element).closest('a')) { event.preventDefault(); if (!start) menu ??= { x: event.clientX, y: event.clientY } } }}
    ondblclick={() => canAct && !getSelection()?.toString().includes(' ') && onreply()}>
    {#if pull}<span class="hint" style:opacity={pull / 48} style:scale={Math.min(1, pull / 48)}><Icon name="reply" size={20} /></span>{/if}
    {#if chat.kind === 'group' && !own}<span class="face">{#if last}<Avatar id={message.sender} name={app.name(message.sender)} image={app.avatar(message.sender)} size={30} />{/if}</span>{/if}
    <div class="column" style:translate="{pull}px 0">
      {#if chat.kind === 'group' && !own && first}<span class="sender">{app.name(message.sender)}</span>{/if}
      {#if message.body.t === 'call'}
        {const seconds = $derived(message.body.seconds)}
        <div class="bubble call"><Icon name="call" size={18} /><span>{seconds !== 0 ? t('callEnded') : t(own ? 'callUnanswered' : 'callMissed')}</span>{#if seconds}<span class="mono">{formatClock(seconds)}</span>{/if}</div>
      {:else if message.body.t === 'deleted'}<div class="bubble gone">{t('deleted')}</div>
      {:else if once}
        <button class="bubble once" disabled={onceState !== null || chat.state !== 'active'} onclick={open}>
          <Icon name="once" size={26} /><span><b>{t(once.kind === 'video' ? 'onceVideo' : once.kind === 'voice' ? 'onceVoice' : 'oncePhoto')}</b><small>{opening !== null ? `${Math.round(opening * 100)}%` : (onceState ?? t('onceOpen'))}</small></span>
        </button>
      {:else}
        <div class={['bubble', { jumbo, media }]}>
          {#if message.forwarded}<span class="passed"><Icon name="forward" size={14} />{t('forwarded')}</span>{/if}
          {#if message.reply}
            <button class="quote" onclick={() => quoted && onjump(quoted.id)}><b>{quoted ? app.name(quoted.sender) : ''}</b><span class="ellipsis">{quoteText}</span></button>
          {/if}
          {#each files as file (file.blob)}<Attachment {file} {own} auto={chat.state !== 'request'} {onview} />{/each}
          {#if text}<p class="text selectable">{#each parts as part}{#if part.link}<a href={part.text} target="_blank" rel="noreferrer noopener">{part.text}</a>{:else if part.mention}<b class={['at', { me: message.mentions?.[app.me] === part.text }]}>{part.text}</b>{:else}{part.text}{/if}{/each}</p>{/if}
        </div>
      {/if}
      {#if reactions.length}
        <div class="reactions">{#each reactions as [emoji, who] (emoji)}<button class={{ mine: who.includes(app.me) }} title={who.map(app.name).join(', ')} disabled={!canAct} onclick={() => react(emoji)}>{emoji}{#if who.length > 1}<span class="mono">{who.length}</span>{/if}</button>{/each}</div>
      {/if}
      {#if last || progress === 'failed' || progress === 'pending'}
        <div class="meta mono">
          {#if progress === 'failed'}<button class="failed" onclick={() => app.session!.engine.retry(message.id)}>{t('failed')} · {t('retry')}</button>
          {:else}{#if message.expires}<Icon name="timer" size={12} />{/if}<time>{formatTime(message.ts, app.language)}</time>{#if message.edited}<span>{t('edited')}</span>{/if}{#if progress && (alive || once) && chat.kind !== 'self'}<Status state={progress} label={final} />{/if}{/if}
        </div>
      {:else if message.edited}<div class="meta mono">{t('edited')}</div>{/if}
    </div>
    {#if alive || once}
      <div class="tools">
        {#if canAct}<button class="icon" onclick={() => (picking = true)} aria-label={t('react')}><Icon name="smile" size={18} /></button><button class="icon" onclick={onreply} aria-label={t('reply')}><Icon name="reply" size={18} /></button>{/if}
        <button class="icon" onclick={(event) => { const box = event.currentTarget.getBoundingClientRect(); menu = { x: box.left, y: box.bottom } }} aria-label={t('more')}><Icon name="more" size={18} /></button>
      </div>
    {/if}
  </div>
{/if}

{#if menu}
  <Menu x={menu.x} y={menu.y} {items} onclose={() => (menu = null)}>
    {#snippet top()}
      {#if canAct}<div class="quick">{#each QUICK as emoji}<button class={{ mine: message.reactions[emoji]?.includes(app.me) }} onclick={() => react(emoji)}>{emoji}</button>{/each}<button onclick={() => { menu = null; picking = true }} aria-label={t('more')}><Icon name="plus" size={18} /></button></div>{/if}
    {/snippet}
  </Menu>
{/if}
{#if picking}<Sheet title={t('react')} onclose={() => (picking = false)}><EmojiPicker onpick={react} /></Sheet>{/if}

<style>
  .notice { text-align: center; font-size: 13px; color: var(--ink-2); padding: 8px 24px; }
  .line { position: relative; display: flex; align-items: flex-end; gap: 8px; padding-top: 2px; touch-action: pan-y; }
  .first { padding-top: 12px; }
  .own { flex-direction: row-reverse; }
  .column { max-width: min(560px, 80%); min-width: 0; display: flex; flex-direction: column; align-items: flex-start; transition: translate 320ms cubic-bezier(.34, 1.56, .64, 1); }
  .pulling .column { transition: none; }
  .own .column { align-items: flex-end; }
  .face { width: 30px; flex: none; }
  .hint { position: absolute; left: 4px; bottom: 10px; }
  .sender { font-size: 13px; font-weight: 600; padding: 0 0 3px; }
  .bubble { max-width: 100%; padding: 8px 13px 9px; background: var(--surface); box-shadow: inset 0 0 0 1px var(--line); border-radius: var(--r-bubble); overflow: hidden; }
  /* A run of messages hangs together on the side of whoever wrote it. */
  .line:not(.first) .bubble { border-top-left-radius: 6px; } .own.line:not(.first) .bubble { border-top-left-radius: var(--r-bubble); border-top-right-radius: 6px; }
  .own .bubble { background: var(--ink); color: var(--paper); box-shadow: none; }
  .bubble.media { padding: 4px; display: grid; gap: 4px; } .bubble.media .text { padding: 6px 9px 5px; } .bubble.media .quote { margin: 4px 4px 8px; }
  .bubble.jumbo, .own .bubble.jumbo { background: none; box-shadow: none; padding: 4px 0; } .jumbo .text { font-size: 46px; line-height: 1.15; }
  .bubble.gone, .own .bubble.gone { background: none; color: var(--ink-2); box-shadow: inset 0 0 0 1px var(--line); font-size: 14px; }
  .call { display: flex; align-items: center; gap: 10px; }
  .once { display: flex; align-items: center; gap: 12px; opacity: 1; text-align: left; } .once span { min-width: 0; } .once b, .once small { display: block; } .once small { font-size: 13px; opacity: .75; }
  .once:not(:disabled) :global(svg) { color: var(--yellow); }
  .passed { display: flex; align-items: center; gap: 6px; font-size: 12px; opacity: .75; padding-bottom: 3px; } .media .passed { padding: 4px 9px 2px; }
  .at { font-weight: 600; } .at.me { background: var(--yellow); color: var(--on-yellow); border-radius: 4px; padding: 0 3px; }
  .text { white-space: pre-wrap; overflow-wrap: anywhere; }
  a { color: inherit; text-decoration: underline; text-underline-offset: 2px; text-decoration-color: var(--yellow); text-decoration-thickness: 2px; }
  .quote { display: block; width: 100%; max-width: 100%; padding: 2px 10px 3px 14px; margin: 2px 0 8px; font-size: 13px; line-height: 1.4; background: linear-gradient(90deg, var(--red) 0 2px, var(--yellow) 2px 4px, var(--sea) 4px 6px, transparent 6px); }
  .own .quote { background: linear-gradient(90deg, #E0503A 0 2px, #E5A815 2px 4px, #7FB0B5 4px 6px, transparent 6px); }
  :global([data-theme='dark']) .own .quote { background: linear-gradient(90deg, #C4341C 0 2px, #E5A815 2px 4px, #0E3B43 4px 6px, transparent 6px); }
  .quote b, .quote span { display: block; } .quote span { opacity: .8; }
  .meta { display: flex; align-items: center; gap: 7px; min-height: 18px; margin-top: 4px; font-size: 11px; color: var(--ink-2); }
  .failed { color: var(--red); min-height: 32px; }
  .reactions { display: flex; flex-wrap: wrap; gap: 4px; margin-top: 4px; }
  .reactions button { display: flex; align-items: center; gap: 5px; height: 28px; padding: 0 9px; border: 1px solid var(--line); border-radius: var(--pill); background: var(--paper); font-size: 14px; opacity: 1; animation: pop .35s cubic-bezier(.34, 1.56, .64, 1); }
  .reactions .mine { border-color: var(--yellow); box-shadow: inset 0 0 0 1px var(--yellow); } .reactions .mono { font-size: 11px; }
  .tools { display: none; align-self: center; }
  .tools .icon { width: 34px; height: 34px; color: var(--ink-2); }
  @media (hover: hover) and (pointer: fine) { .tools { display: flex; opacity: 0; transition: opacity var(--t-fast); } .line:hover .tools, .tools:focus-within { opacity: 1; } }
  .quick { display: flex; border-bottom: 1px solid var(--line); padding: 0 0 5px; margin-bottom: 5px; }
  .quick button { width: 42px; height: 44px; font-size: 22px; display: grid; place-items: center; border-radius: calc(var(--r) - 1px); transition: transform var(--t-fast); } .quick button:hover { transform: scale(1.25); } .quick .mine { box-shadow: inset 0 -3px var(--yellow); }
  .line:global(.flash) .bubble { animation: flash 1.4s ease-out; }
  @keyframes flash { 0%, 50% { box-shadow: 0 0 0 3px var(--yellow); } } @keyframes pop { from { transform: scale(.3); } }
</style>
