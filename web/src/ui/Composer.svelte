<script lang="ts">
  import { onDestroy, tick, untrack } from 'svelte'
  import { slide } from 'svelte/transition'
  import type { ChatId, Mentions, Message } from '../core/model.ts'
  import { app, type Extra, formatSize, t } from '../lib/app.svelte.ts'
  import { type Candidate, mentionsIn, typedMention } from '../lib/mentions.ts'
  import { prepare, type Prepared } from '../lib/media.ts'
  import Avatar from './Avatar.svelte'
  import EmojiPicker from './EmojiPicker.svelte'
  import Icon from './Icon.svelte'
  import RecordingBar from './RecordingBar.svelte'

  let { chat, reply, editing, onsend, onedit, oncancel, oneditlast }: {
    chat: ChatId; reply: Message | null; editing: Message | null
    onsend: (text: string, files: Prepared[], extra: Extra) => void; onedit: (text: string, mentions?: Mentions) => void
    oncancel: () => void; oneditlast: () => void
  } = $props()

  let text = $state(untrack(() => app.drafts[chat] ?? ''))
  let area = $state<HTMLTextAreaElement>()!
  let picker = $state<HTMLInputElement>()!
  let files = $state.raw<{ file: File; url: string }[]>([])
  let asFile = $state(false)
  let once = $state(false)
  let emoji = $state(false)
  let working = $state(false)
  let recording = $state(false)
  const touch = matchMedia('(pointer: coarse)').matches
  const ready = $derived(!!text.trim() || files.length > 0)

  const canBeOnce = $derived(files.length === 1 && /^(image|video)\//.test(files[0]!.file.type))

  // Mentions: a list of names appears while one is typed after an @.
  const people = $derived.by(() => {
    const current = app.chats.find((candidate) => candidate.id === chat)
    return current ? app.mentionable(current) : []
  })
  let naming = $state<string | null>(null)
  let marked = $state(0)
  const chosen = new Set<string>()
  const fold = (value: string) => value.toLocaleLowerCase(app.language)
  const suggestions = $derived(
    naming === null ? []
    : people.filter(({ account, label }) => fold(label.slice(1)).startsWith(fold(naming!)) || fold(app.name(account)).startsWith(fold(naming!))).slice(0, 6),
  )
  function look() {
    naming = people.length && area ? typedMention(area.value, area.selectionStart) : null
    marked = 0
  }
  function mention({ account, label }: Candidate) {
    const end = area.selectionStart
    const start = end - naming!.length - 1
    text = `${text.slice(0, start)}${label} ${text.slice(end)}`
    chosen.add(account)
    naming = null
    const cursor = start + label.length + 1
    void tick().then(() => { area.focus(); area.setSelectionRange(cursor, cursor); oninput() })
  }

  export const focus = () => area?.focus()
  export function addFiles(added: File[]) {
    const limit = app.config?.maxFileBytes ?? Infinity
    if (added.some((file) => file.size > limit)) app.say(t('fileTooBig', { size: formatSize(limit, app.language) }))
    files = [...files, ...added.filter((file) => file.size <= limit)
      .map((file) => ({ file, url: file.type.startsWith('image/') ? URL.createObjectURL(file) : '' }))].slice(0, 10)
    focus()
  }

  $effect(() => {
    if (!touch) area?.focus()
  })
  let before = ''
  $effect(() => {
    const target = editing
    untrack(() => {
      if (target && 'text' in target.body) {
        before = text
        text = target.body.text
      } else if (before) {
        text = before
        before = ''
      }
      void tick().then(() => { fit(); if (target) focus() })
    })
  })
  function fit() {
    if (!area) return
    area.style.height = 'auto'
    area.style.height = `${Math.min(area.scrollHeight, 180)}px`
  }
  function oninput() {
    fit()
    look()
    if (editing) return
    app.drafts[chat] = text
    void app.sendTyping(!!text.trim())
  }
  async function submit() {
    if (!ready || working) return
    const value = text.trim()
    const mentions = mentionsIn(value, people, chosen)
    naming = null
    if (editing) {
      if (!value) return
      text = before
      before = ''
      onedit(value, mentions)
    } else {
      working = true
      const prepared = await Promise.all(files.map(({ file }) => prepare(file, asFile && !once)))
      const extra: Extra = { ...(mentions ? { mentions } : {}), ...(once && canBeOnce ? { once } : {}) }
      working = false
      files.forEach(({ url }) => url && URL.revokeObjectURL(url))
      files = []
      asFile = once = false
      chosen.clear()
      text = ''
      delete app.drafts[chat]
      void app.sendTyping(false)
      onsend(value, prepared, extra)
    }
    emoji = false
    await tick()
    fit()
    focus()
  }
  function keydown(event: KeyboardEvent) {
    if (event.isComposing) return
    if (suggestions.length) {
      const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0
      if (step) marked = (marked + step + suggestions.length) % suggestions.length
      else if (event.key === 'Enter' || event.key === 'Tab') mention(suggestions[marked]!)
      else if (event.key === 'Escape') naming = null
      if (step || ['Enter', 'Tab', 'Escape'].includes(event.key)) return event.preventDefault()
    }
    if (event.key === 'Enter' && !event.shiftKey && !touch) {
      event.preventDefault()
      void submit()
    } else if (event.key === 'ArrowUp' && !text && !editing) {
      event.preventDefault()
      oneditlast()
    } else if (event.key === 'Escape' && (editing || reply || emoji || files.length)) {
      event.preventDefault()
      if (emoji) emoji = false
      else if (files.length && !editing && !reply) files = []
      else cancel()
    }
  }
  function cancel() {
    if (editing) { text = before; before = '' }
    oncancel()
  }
  function insert(value: string) {
    const [start, end] = [area.selectionStart, area.selectionEnd]
    text = text.slice(0, start) + value + text.slice(end)
    void tick().then(() => { area.setSelectionRange(start + value.length, start + value.length); oninput() })
  }
  onDestroy(() => void app.sendTyping(false))
</script>

<div class="composer">
  {#if editing || reply}
    {const target = $derived(editing ?? reply)}
    <div class="context" transition:slide={{ duration: 200 }}>
      <span><b>{editing ? t('editing') : app.name(target!.sender)}</b><span class="ellipsis muted">{'text' in target!.body && target!.body.text ? target!.body.text : t('file')}</span></span>
      <button class="icon" onclick={cancel} aria-label={t('cancel')}><Icon name="close" size={18} /></button>
    </div>
  {/if}
  {#if files.length && !editing}
    <div class="files" transition:slide={{ duration: 200 }}>
      <div class="strip">{#each files as entry (entry)}
        <div class="item">{#if entry.url}<img src={entry.url} alt={entry.file.name} />{:else}<Icon name="file" /><span class="ellipsis">{entry.file.name}</span><small class="mono">{formatSize(entry.file.size, app.language)}</small>{/if}
          <button onclick={() => (files = files.filter((other) => other !== entry))} aria-label={t('delete')}><Icon name="close" size={14} /></button></div>
      {/each}</div>
      {#if canBeOnce}<label title={t('onceSendNote')}><input type="checkbox" bind:checked={once} /> {t('onceSend')}<span class="muted">{t('onceSendNote')}</span></label>{/if}
      {#if !(once && canBeOnce) && files.some(({ file }) => file.type.startsWith('image/'))}<label title={t('asFileNote')}><input type="checkbox" bind:checked={asFile} /> {t('asFile')}<span class="muted">{t('asFileNote')}</span></label>{/if}
    </div>
  {/if}
  {#if suggestions.length}
    <div class="names" role="listbox" aria-label={t('mentionPeople')} transition:slide={{ duration: 160 }}>
      {#each suggestions as person, index (person.account)}
        <button role="option" aria-selected={index === marked} class={{ marked: index === marked }} onpointerdown={(event) => event.preventDefault()} onclick={() => mention(person)}>
          <Avatar id={person.account} name={app.name(person.account)} image={app.avatar(person.account)} size={28} /><span class="ellipsis">{person.label.slice(1)}</span>{#if app.name(person.account) !== person.label.slice(1)}<span class="ellipsis muted">{app.name(person.account)}</span>{/if}
        </button>
      {/each}
    </div>
  {/if}
  {#if emoji}<div transition:slide={{ duration: 220 }}><EmojiPicker onpick={insert} /></div>{/if}
  {#if recording}
    <RecordingBar onsend={(voice, single) => onsend('', [voice], single ? { once: true } : {})} onclose={() => (recording = false)} />
  {:else}
    <div class="bar">
      {#if !editing}<button class="icon" onclick={() => picker.click()} aria-label={t('attach')}><Icon name="attach" /></button>{/if}
      <input bind:this={picker} type="file" multiple hidden onchange={() => { addFiles([...(picker.files ?? [])]); picker.value = '' }} />
      <textarea class="scroll" rows="1" bind:this={area} bind:value={text} {oninput} onclick={look} onblur={() => (naming = null)} onkeydown={keydown} placeholder={t('message')} aria-label={t('message')} maxlength="20000"
        onpaste={(event) => { const pasted = [...(event.clipboardData?.files ?? [])]; if (pasted.length) { event.preventDefault(); addFiles(pasted) } }}></textarea>
      {#if !touch}<button class="icon" onclick={() => (emoji = !emoji)} aria-expanded={emoji} aria-label={t('emoji')}><Icon name="smile" /></button>{/if}
      {#if ready || editing}<button class="icon go" onpointerdown={(event) => event.preventDefault()} onclick={submit} disabled={!ready || working} aria-label={t(editing ? 'save' : 'send')}><Icon name={editing ? 'check' : 'send'} /></button>
      {:else}<button class="icon" onclick={() => (recording = true)} aria-label={t('recordVoice')}><Icon name="mic" /></button>{/if}
    </div>
  {/if}
</div>

<style>
  .composer { width: 100%; max-width: 860px; margin: 0 auto; padding: 0 20px max(14px, var(--bottom)); } :global(.keyboard) .composer { padding-bottom: 6px; }
  .bar { display: flex; align-items: flex-end; gap: 2px; border: 1px solid var(--line); border-radius: 26px; background: var(--surface); padding: 3px; transition: border-color var(--t-fast); }
  .bar:focus-within { border-color: var(--ink); }
  textarea { flex: 1; min-width: 0; padding: 10px 8px; font-size: 16px; line-height: 24px; max-height: 180px; } textarea:focus-visible { outline: none; }
  .go { background: var(--ink); color: var(--paper); animation: pop .3s cubic-bezier(.34, 1.56, .64, 1); } .go:hover:not(:disabled) { background: var(--ink) !important; }
  .context { display: flex; align-items: center; margin-bottom: 8px; padding-left: 16px; background: linear-gradient(90deg, var(--red) 0 2px, var(--yellow) 2px 4px, var(--sea) 4px 6px, transparent 6px); font-size: 14px; }
  .context > span { flex: 1; min-width: 0; } .context b, .context .ellipsis { display: block; }
  .names { margin-bottom: 8px; padding: 4px; border: 1px solid var(--line); border-radius: var(--r); background: var(--surface); }
  .names button { display: flex; align-items: center; gap: 10px; width: 100%; min-height: 44px; padding: 0 10px; border-radius: calc(var(--r) - 4px); } .names .marked { background: var(--paper-2); }
  .files { padding-bottom: 10px; } .strip { display: flex; gap: 8px; overflow-x: auto; padding: 6px 0; }
  .item { position: relative; width: 92px; height: 92px; flex: none; border: 1px solid var(--line); border-radius: var(--r); display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 3px; font-size: 11px; padding: 6px; }
  .item span { width: 100%; text-align: center; } .item img { border-radius: inherit; position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }
  .item button { position: absolute; top: 4px; right: 4px; width: 26px; height: 26px; border-radius: 50%; background: var(--ink); color: var(--paper); display: grid; place-items: center; }
  label { display: flex; align-items: center; gap: 8px; font-size: 13px; flex-wrap: wrap; min-height: 32px; } label input { accent-color: var(--ink); width: 18px; height: 18px; }
  @keyframes pop { from { transform: scale(.5); } }
  @media (max-width: 819px) { .composer { padding-inline: 10px; } }
</style>
