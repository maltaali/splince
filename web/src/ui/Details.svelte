<script lang="ts">
  import { formatId } from '../core/identity.ts'
  import { app, t } from '../lib/app.svelte.ts'
  import { formatTimer, TIMERS } from '../lib/format.ts'
  import { makeAvatar } from '../lib/media.ts'
  import Avatar from './Avatar.svelte'
  import Icon from './Icon.svelte'
  import Menu, { type MenuItem } from './Menu.svelte'
  import People from './People.svelte'
  import Sheet from './Sheet.svelte'
  import Switch from './Switch.svelte'

  const chat = $derived(app.current!)
  const engine = $derived(app.session!.engine)
  const group = $derived(chat.kind === 'group')
  const admin = $derived(!group || chat.admins.includes(app.me))
  const active = $derived(chat.state === 'active')
  const contact = $derived(chat.peer ? app.vault.contact(chat.peer) : null)
  const prefs = $derived(app.vault.chatPrefs(chat.id))

  let sheet = $state<'timer' | 'add' | 'remove' | null>(null)
  let chosen = $state.raw<string[]>([])
  let menu = $state.raw<{ account: string; x: number; y: number } | null>(null)
  let picker = $state<HTMLInputElement>()

  const rename = (value: string) => {
    const name = value.trim()
    if (group) { if (name && name !== chat.name) void app.attempt(() => engine.updateGroup(chat.id, { name })) }
    else if (chat.peer && name !== contact!.name) void app.attempt(() => engine.setContact(chat.peer!, { name }))
  }
  const memberItems = (account: string): MenuItem[] => [
    { label: t('writeTo'), icon: 'reply', run: () => app.startChat(account) },
    ...(admin && active ? [
      { label: t(chat.admins.includes(account) ? 'removeAdmin' : 'makeAdmin'), icon: 'key' as const, run: () => app.attempt(() => engine.updateGroup(chat.id, { admins: chat.admins.includes(account) ? chat.admins.filter((other) => other !== account) : [...chat.admins, account] })) },
      { label: t('removeMember'), icon: 'close' as const, danger: true, run: () => app.attempt(() => engine.removePerson(chat.id, account)) },
    ] : []),
  ]
</script>

<div class="panel">
  <header><button class="icon" onclick={() => (app.panel = 'none')} aria-label={t('close')}><Icon name="close" /></button><h1 class="title">{t('details')}</h1></header>
  <div class="scroll body">
    <div class="top">
      {#if chat.kind !== 'self'}
        <button disabled={!group || !admin || !active} style:opacity="1" onclick={() => picker?.click()} aria-label={t('changePhoto')}><Avatar id={chat.peer ?? chat.id} name={app.chatName(chat)} image={app.chatAvatar(chat)} size={112} /></button>
        <input bind:this={picker} type="file" accept="image/*" hidden onchange={() => { const file = picker!.files?.[0]; if (file) void app.attempt(async () => engine.updateGroup(chat.id, { avatar: await makeAvatar(file) })) }} />
      {/if}
      {#key chat.id + (chat.peer ? contact!.name : chat.name)}
        <input class="name" value={chat.peer ? contact!.name : app.chatName(chat)} placeholder={app.chatName(chat)} maxlength="60" readonly={chat.kind === 'self' || (group && (!admin || !active))} aria-label={t(group ? 'groupName' : 'nickname')}
          onblur={(event) => rename(event.currentTarget.value)} onkeydown={(event) => event.key === 'Enter' && event.currentTarget.blur()} />
      {/key}
      {#if chat.peer}<p class="muted small">{t('nickname')} · {t('nicknameHint')}</p>{/if}
    </div>
    {#if chat.peer}
      {#if app.profiles[chat.peer]?.bio}<p class="bio selectable">{app.profiles[chat.peer].bio}</p>{/if}
      <button class="id mono" onclick={async () => { await navigator.clipboard.writeText(formatId(chat.peer!)); app.say(t('copied')) }}><span>{formatId(chat.peer)}</span><Icon name="copy" size={16} /></button>
      <p class="muted small">{t('idNote')}</p>
    {/if}

    {#if group}
      {const notify = $derived(prefs.muted ? 'none' : prefs.mentionsOnly ? 'mentions' : 'all')}
      <h2 class="label">{t('notifications')}</h2>
      <div class="segments">{#each [['all', 'notifyAll'], ['mentions', 'notifyMentions'], ['none', 'notifyNone']] as const as [value, label]}<button class={{ on: notify === value }} aria-pressed={notify === value} onclick={() => app.attempt(() => engine.setChatPrefs(chat.id, { muted: value === 'none', mentionsOnly: value === 'mentions' }))}>{t(label)}</button>{/each}</div>
      {#if notify === 'mentions'}<p class="muted small">{t('notifyMentionsNote')}</p>{/if}
    {:else if chat.kind !== 'self'}<Switch label={t('notifications')} checked={!prefs.muted} onchange={(on) => app.attempt(() => engine.setChatPrefs(chat.id, { muted: !on }))} />{/if}
    <button class="row" disabled={!admin || !active} onclick={() => (sheet = 'timer')}><span class="grow">{t('timer')}</span><span class="muted">{formatTimer(chat.timer, app.language)}</span></button>

    {#if group}
      <h2 class="label">{t('members')} · {chat.accounts.length}</h2>
      {#if admin && active}<button class="row" onclick={() => { chosen = []; sheet = 'add' }}><span class="plus"><Icon name="plus" /></span><span class="grow">{t('addPeople')}</span></button>{/if}
      {#each chat.accounts as account (account)}
        <button class="row" disabled={account === app.me} style:opacity="1" onclick={(event) => (menu = { account, x: event.clientX, y: event.clientY })}>
          <Avatar id={account} name={account === app.me ? app.vault.profile.name : app.name(account)} image={app.avatar(account)} size={38} /><span class="grow ellipsis">{app.name(account)}</span>{#if chat.admins.includes(account)}<span class="label">{t('admin')}</span>{/if}
        </button>
      {/each}
    {/if}

    <div class="end">
      {#if chat.peer}<button class="row red" onclick={() => app.attempt(() => engine.setContact(chat.peer!, { blocked: !contact!.blocked }))}>{t(contact!.blocked ? 'unblock' : 'block')}</button>{/if}
      <button class="row red" onclick={() => (sheet = 'remove')}>{t(group && active ? 'leaveGroup' : 'deleteChat')}</button>
    </div>
  </div>
</div>

{#if menu}<Menu x={menu.x} y={menu.y} items={memberItems(menu.account)} onclose={() => (menu = null)} />{/if}
{#if sheet === 'timer'}
  <Sheet title={t('timer')} onclose={() => (sheet = null)}><p class="muted">{t('timerNote')}</p>
    {#each TIMERS as seconds}<button class="row" onclick={() => { sheet = null; if (seconds !== chat.timer) void app.attempt(() => engine.setTimer(chat.id, seconds)) }}><span class="grow">{formatTimer(seconds, app.language)}</span>{#if seconds === chat.timer}<Icon name="check" size={20} />{/if}</button>{/each}
  </Sheet>
{:else if sheet === 'add'}
  <Sheet title={t('addPeople')} onclose={() => (sheet = null)}><People bind:chosen without={chat.accounts} />
    <button class="btn primary wide" style="margin-top:18px" disabled={!chosen.length} onclick={() => { sheet = null; void app.attempt(() => engine.addPeople(chat.id, chosen)) }}>{t('addPeople')}</button></Sheet>
{:else if sheet === 'remove'}
  <Sheet title={t(group && active ? 'leaveGroup' : 'deleteChat')} onclose={() => (sheet = null)}><p class="muted" style="margin-bottom:20px">{t(group && active ? 'leaveGroupNote' : 'deleteChatNote')}</p>
    <button class="btn danger wide" onclick={() => { sheet = null; void app.deleteChat(chat, group && active) }}>{t(group && active ? 'leaveGroup' : 'deleteChat')}</button></Sheet>
{/if}

<style>
  .panel { height: 100%; display: flex; flex-direction: column; } header { display: flex; align-items: center; gap: 6px; padding: 10px; min-height: 64px; }
  .body { flex: 1; min-height: 0; padding: 0 20px 32px; }
  .top { display: flex; flex-direction: column; align-items: center; gap: 6px; padding: 12px 0 20px; }
  .name { width: 100%; text-align: center; font: 700 24px/1.3 var(--font); letter-spacing: -.02em; margin-top: 8px; border-bottom: 1px solid transparent; } .name:focus { border-color: var(--ink); outline: none; } .name::placeholder { color: var(--ink); }
  .small { font-size: 13px; } .bio { text-align: center; overflow-wrap: anywhere; } .id { width: 100%; display: flex; justify-content: space-between; align-items: center; font-size: 12px; padding: 10px 12px; border: 1px solid var(--line); border-radius: var(--r); margin-bottom: 8px; min-height: 44px; }
  h2 { margin: 28px 0 6px; } .plus { width: 38px; height: 38px; border-radius: 50%; border: 1px solid var(--ink); display: grid; place-items: center; }
  .end { margin-top: 28px; border-top: 1px solid var(--line); } .red { color: var(--red); }
</style>
