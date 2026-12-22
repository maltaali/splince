<script lang="ts">
  import { fly } from 'svelte/transition'
  import type { ServerConfig } from '../../../shared/protocol.ts'
  import type { Preferences, Theme } from '../core/model.ts'
  import { BIO_LENGTH } from '../core/content.ts'
  import { formatId } from '../core/identity.ts'
  import { app, formatSize, t } from '../lib/app.svelte.ts'
  import { formatTimer, TIMERS } from '../lib/format.ts'
  import { parseLinkCode } from '../lib/link.ts'
  import { makeAvatar, saveFile } from '../lib/media.ts'
  import type { StringKey } from '../lib/strings.ts'
  import Avatar from './Avatar.svelte'
  import Hold from './Hold.svelte'
  import Icon, { type IconName } from './Icon.svelte'
  import Mark from './Mark.svelte'
  import Scanner from './Scanner.svelte'
  import Sheet from './Sheet.svelte'
  import Strands from './Strands.svelte'
  import Switch from './Switch.svelte'

  type Page = 'phrase' | 'devices' | 'privacy' | 'appLock' | 'notifications' | 'appearance' | 'backup' | 'about' | 'erase'
  const pages: [Page, IconName][] = [['phrase', 'key'], ['devices', 'device'], ['privacy', 'eye'], ['appLock', 'lock'], ['notifications', 'bell'], ['appearance', 'theme'], ['backup', 'archive'], ['about', 'info'], ['erase', 'trash']]
  let page = $state<Page | null>(null)
  let sheet = $state<'timer' | 'link' | 'confirm' | null>(null)
  const engine = app.session!.engine
  const prefs = $derived(app.vault.prefs)
  const set = (change: Partial<Preferences>) => app.attempt(() => engine.setPreferences(change))
  const desktop = window.splinceDesktop

  let picker = $state<HTMLInputElement>()
  const profile = $derived(app.vault.profile)
  const setProfile = (change: Partial<typeof profile>) => app.attempt(() => engine.setProfile({ ...profile, ...change }))

  let shown = $state(false)

  let devices = $state.raw<{ device: string; createdDay: string; seenDay: string }[]>([])
  let removing = $state.raw<string | null>(null)
  const loadDevices = async () => { devices = (await app.attempt(() => app.session!.net.call('devices.list', {})))?.devices ?? devices }
  let linkCode = $state('')
  let receiver: Uint8Array | null = null
  let linking = $state<number | null>(null)
  function readCode(text: string) {
    receiver = parseLinkCode(text)
    if (receiver) sheet = 'confirm'
  }
  async function link() {
    linking = 0
    const done = await app.attempt(async () => { await app.linkDevice(receiver!, (part) => (linking = part)); return true })
    linking = null
    sheet = null
    linkCode = ''
    if (done) { app.say(t('linked')); setTimeout(loadDevices, 4000) }
  }

  let passphrase = $state('')
  let repeated = $state('')
  let busy = $state(false)
  async function lock() {
    if (passphrase.length < 8) return app.say(t('passphraseShort'))
    if (passphrase !== repeated) return app.say(t('passphraseMismatch'))
    busy = true
    await new Promise((resolve) => setTimeout(resolve, 60))
    await app.attempt(() => app.setLock(passphrase))
    passphrase = repeated = ''
    busy = false
  }

  let backupPicker = $state<HTMLInputElement>()
  async function restore() {
    const file = backupPicker!.files?.[0]
    if (!file) return
    busy = true
    try {
      await engine.importBackup(new Uint8Array(await file.arrayBuffer()))
      app.say(t('backupDone'))
    } catch {
      app.say(t('backupWrong'))
    }
    busy = false
  }

  let startup = $state(false)
  void desktop?.getLoginItem().then((on) => (startup = on))
  const openPage = (next: Page) => { page = next; shown = false; if (next === 'devices') void loadDevices() }
  const limits = (config: ServerConfig) => formatSize(config.maxFileBytes, app.language)
</script>

<div class="panel">
  <header><button class="icon" onclick={() => (page ? (page = null) : (app.panel = 'none'))} aria-label={t('back')}><Icon name="back" /></button><h1>{t((page ?? 'settings') as StringKey)}</h1></header>
  {#key page}
    <div class="scroll body" in:fly={{ x: page ? 40 : -40, duration: 320 }}>
      {#if !page}
        <div class="profile">
          <button onclick={() => picker!.click()} aria-label={t('changePhoto')}><Avatar id={app.me} name={profile.name} image={profile.avatar} size={76} /></button>
          <div>
            <input class="name" value={profile.name} maxlength="40" aria-label={t('yourName')} onblur={(event) => { const name = event.currentTarget.value.trim(); if (name && name !== profile.name) void setProfile({ name }) }} onkeydown={(event) => event.key === 'Enter' && event.currentTarget.blur()} />
            <input class="bio" value={profile.bio ?? ''} maxlength={BIO_LENGTH} placeholder={t('bio')} aria-label={t('bio')} onblur={(event) => { const bio = event.currentTarget.value.trim(); if (bio !== (profile.bio ?? '')) void setProfile({ bio }) }} onkeydown={(event) => event.key === 'Enter' && event.currentTarget.blur()} />
            <button class="mono id" onclick={async () => { await navigator.clipboard.writeText(formatId(app.me)); app.say(t('copied')) }}>{formatId(app.me)}</button>
            {#if profile.avatar}<button class="muted remove" onclick={() => setProfile({ avatar: '' })}>{t('removePhoto')}</button>{/if}
          </div>
          <input bind:this={picker} type="file" accept="image/*" hidden onchange={() => { const file = picker!.files?.[0]; if (file) void app.attempt(async () => setProfile({ avatar: await makeAvatar(file) })) }} />
        </div>
        {#each pages as [name, icon]}<button class="row" onclick={() => openPage(name)}><Icon name={icon} /><span class="grow">{t(name)}</span>{#if name === 'phrase' && !app.settings.phraseSaved}<i class="dot"></i>{/if}<Icon name="right" size={18} /></button>{/each}
      {:else if page === 'phrase'}
        <p class="muted">{t('phraseNote')}</p>
        {#if shown}
          <ol class="words selectable">{#each app.phrase().split(' ') as word, i}<li class="mono" in:fly={{ y: 10, delay: i * 35, duration: 260 }}><span class="muted">{i + 1}</span>{word}</li>{/each}</ol>
          <button class="btn primary wide" onclick={() => { app.saveSettings({ phraseSaved: true }); page = null }}>{t('phraseSaved')}</button>
        {:else}<button class="btn primary wide" onclick={() => (shown = true)}>{t('phraseShow')}</button>{/if}
      {:else if page === 'devices'}
        <button class="btn primary wide" onclick={() => (sheet = 'link')}><Icon name="plus" size={18} />{t('linkDevice')}</button>
        <div class="gap"></div>
        {#each devices as entry (entry.device)}
          {const mine = $derived(entry.device === engine.secrets.device)}
          <div class="row"><Icon name="device" /><span class="grow"><b>{mine ? t('thisDevice') : entry.device.slice(0, 5)}</b><small class="muted">{t('lastSeen', { date: new Intl.DateTimeFormat(app.language, { day: 'numeric', month: 'long' }).format(new Date(entry.seenDay)) })}</small></span>
            {#if !mine}<button class="btn small" onclick={() => (removing = entry.device)}>{t('removeDevice')}</button>{/if}</div>
        {/each}
      {:else if page === 'privacy'}
        <h2 class="label">{t('reach')}</h2>
        <div class="segments">{#each [['everyone', 'reachEveryone'], ['groups', 'reachGroups'], ['contacts', 'reachContacts']] as const as [value, label]}<button class={{ on: prefs.reach === value }} aria-pressed={prefs.reach === value} onclick={() => set({ reach: value })}>{t(label)}</button>{/each}</div>
        <p class="muted note">{t(prefs.reach === 'everyone' ? 'reachNote' : 'reachLimitedNote')}</p>
        <Switch label={t('readReceipts')} note={t('readReceiptsNote')} checked={prefs.readReceipts} onchange={(readReceipts) => set({ readReceipts })} />
        <Switch label={t('typingIndicator')} checked={prefs.typing} onchange={(typing) => set({ typing })} />
        <Switch label={t('relayCalls')} note={t(app.config?.relay ? 'relayCallsNote' : 'relayMissing')} disabled={!app.config?.relay} checked={prefs.relayCalls && !!app.config?.relay} onchange={(relayCalls) => set({ relayCalls })} />
        <button class="row" onclick={() => (sheet = 'timer')}><span class="grow">{t('defaultTimer')}</span><span class="muted">{formatTimer(prefs.timer, app.language)}</span></button>
        {#if desktop && desktop.platform !== 'linux'}<Switch label={t('screenProtection')} checked={app.settings.contentProtection} onchange={(contentProtection) => app.saveSettings({ contentProtection })} />{/if}
      {:else if page === 'appLock'}
        <p class="muted">{t('appLockNote')}</p>
        {#if app.hasLock}
          <h2 class="label">{t('lockAfter')}</h2>
          <div class="segments">{#each [0, 1, 5, 30] as minutes}<button class={{ on: app.settings.lockAfter === minutes }} onclick={() => app.saveSettings({ lockAfter: minutes })}>{minutes ? formatTimer(minutes * 60, app.language) : t('atOnce')}</button>{/each}</div>
          <button class="btn primary wide" onclick={() => app.lock()}>{t('lockNow')}</button>
          <button class="btn wide" onclick={() => app.attempt(() => app.setLock(null))}>{t('turnOff')}</button>
        {:else}
          <form onsubmit={(event) => { event.preventDefault(); void lock() }}>
            <input class="field" type="password" bind:value={passphrase} placeholder={t('newPassphrase')} autocomplete="new-password" />
            <input class="field" type="password" bind:value={repeated} placeholder={t('repeatPassphrase')} autocomplete="new-password" />
            <Strands level={busy ? 1 : 0} height={18} />
            <button class="btn primary wide" disabled={busy || !passphrase}>{t('turnOn')}</button>
          </form>
        {/if}
      {:else if page === 'notifications'}
        {#if !desktop}
          {const state = $derived(app.pushState)}
          <Switch label={t('pushOn')} note={t(state === 'blocked' ? 'pushBlocked' : state === 'install' ? 'pushInstall' : state === 'unsupported' ? 'pushUnsupported' : 'pushNote')} checked={state === 'on'} disabled={state !== 'on' && state !== 'off'} onchange={(on) => app.attempt(() => app.setPush(on))} />
        {/if}
        <Switch label={t('sounds')} checked={app.settings.sounds} onchange={(sounds) => app.saveSettings({ sounds })} />
        <h2 class="label">{t('previews')}</h2>
        <div class="segments">{#each [['full', 'previewFull'], ['name', 'previewName'], ['none', 'previewNone']] as const as [value, label]}<button class={{ on: prefs.previews === value }} onclick={() => set({ previews: value })}>{t(label)}</button>{/each}</div>
      {:else if page === 'appearance'}
        <h2 class="label">{t('theme')}</h2>
        <div class="segments">{#each [['system', 'themeSystem'], ['light', 'themeLight'], ['dark', 'themeDark']] as [Theme, StringKey][] as [value, label]}<button class={{ on: app.settings.theme === value }} onclick={() => app.setTheme(value)}>{t(label)}</button>{/each}</div>
        <h2 class="label">{t('language')}</h2>
        <div class="segments">{#each [['en', 'English'], ['tr', 'Türkçe']] as const as [value, label]}<button class={{ on: app.language === value }} onclick={() => app.saveSettings({ language: value })}>{label}</button>{/each}</div>
        {#if desktop}<Switch label={t('startup')} checked={startup} onchange={(on) => { startup = on; void desktop.setLoginItem(on) }} />{/if}
      {:else if page === 'backup'}
        <p class="muted">{t('backupNote')}</p>
        <button class="btn primary wide" disabled={busy} onclick={() => app.attempt(async () => saveFile(await engine.exportBackup(), `splince-${new Date().toISOString().slice(0, 10)}.backup`))}>{t('backupExport')}</button>
        <button class="btn wide" disabled={busy} onclick={() => backupPicker!.click()}>{t('backupImport')}</button>
        <input bind:this={backupPicker} type="file" hidden onchange={restore} />
        {#if busy}<Strands level={1} height={24} />{/if}
      {:else if page === 'about'}
        <div class="about"><Mark size={88} draw /><p>{t('aboutNote')}</p></div>
        <div class="row"><span class="grow">{t('version')}</span><span class="mono">{__VERSION__}</span></div>
        <button class="row" onclick={app.showAllNotes}><span class="grow">{t('whatsNew')}</span><Icon name="right" size={18} /></button>
        <div class="row"><span class="grow">{t('server')}</span><span class="mono ellipsis">{app.session!.net.host}</span></div>
        {#if app.config}<div class="row"><span class="grow">{t('file')}</span><span class="mono">≤ {limits(app.config)}</span></div>{/if}
        <a class="row" href="https://github.com/maltaali/splince" target="_blank" rel="noreferrer noopener"><span class="grow">{t('sourceCode')}</span><span class="mono">AGPL-3.0</span></a>
        <a class="row" href="https://maltasphere.com" target="_blank" rel="noreferrer noopener"><span class="grow">maltasphere</span><Icon name="right" size={18} /></a>
      {:else}
        <h2 class="title">{t('eraseDevice')}</h2><p class="muted">{t('eraseDeviceNote')}</p><Hold label={t('eraseDevice')} ondone={() => app.attempt(() => app.erase(false))} />
        <div class="gap"></div>
        <h2 class="title">{t('destroy')}</h2><p class="muted">{t('destroyNote')}</p><Hold label={t('destroy')} ondone={() => app.attempt(() => app.erase(true))} />
      {/if}
    </div>
  {/key}
</div>

{#if sheet === 'timer'}
  <Sheet title={t('defaultTimer')} onclose={() => (sheet = null)}>{#each TIMERS as seconds}<button class="row" onclick={() => { sheet = null; void set({ timer: seconds }) }}><span class="grow">{formatTimer(seconds, app.language)}</span>{#if seconds === prefs.timer}<Icon name="check" size={20} />{/if}</button>{/each}</Sheet>
{:else if sheet === 'link'}
  <Sheet title={t('linkDevice')} onclose={() => (sheet = null)}><Scanner onscan={readCode} /><input class="field" style="margin-top:14px" bind:value={linkCode} oninput={() => readCode(linkCode)} placeholder={t('linkCode')} aria-label={t('linkCode')} autocapitalize="none" autocomplete="off" spellcheck="false" /></Sheet>
{:else if sheet === 'confirm'}
  <Sheet title={t(linking === null ? 'linkWarn' : 'transferring')} onclose={() => linking === null && (sheet = null)}>
    {#if linking === null}<p class="muted" style="margin-bottom:20px">{t('linkWarnNote')}</p><button class="btn primary wide" onclick={link}>{t('linkConfirm')}</button>
    {:else}<Strands level={0.9} height={50} weight={4} /><p class="mono" style="text-align:center">{Math.round(linking * 100)}%</p>{/if}
  </Sheet>
{/if}
{#if removing}
  <Sheet title={t('removeDevice')} onclose={() => (removing = null)}><p class="muted" style="margin-bottom:20px">{t('removeDeviceNote')}</p>
    <button class="btn danger wide" onclick={async () => { const device = removing!; removing = null; await app.attempt(() => engine.removeDevice(device)); await loadDevices() }}>{t('removeDevice')}</button></Sheet>
{/if}

<style>
  .panel { height: 100%; display: flex; flex-direction: column; overflow: hidden; } header { display: flex; align-items: center; gap: 6px; padding: 14px 20px 10px 10px; min-height: 64px; }
  h1 { font-size: 26px; letter-spacing: -.035em; line-height: 1.05; }
  .body { flex: 1; min-height: 0; padding: 6px 20px 32px; display: flex; flex-direction: column; gap: 14px; }
  .body > :global(.row) { margin-top: -14px; } .body > * { flex: none; }
  .profile { display: flex; gap: 16px; align-items: center; padding-bottom: 14px; } .profile > div { flex: 1; min-width: 0; }
  .name { width: 100%; font: 700 24px/1.3 var(--font); letter-spacing: -.02em; border-bottom: 1px solid transparent; } .name:focus { border-color: var(--ink); outline: none; }
  .bio { width: 100%; font-size: 14px; min-height: 28px; border-bottom: 1px solid transparent; } .bio:focus { border-color: var(--ink); outline: none; }
  .id { font-size: 11px; color: var(--ink-2); min-height: 28px; } .remove { font-size: 13px; min-height: 28px; }
  .dot { width: 9px; height: 9px; border-radius: 50%; background: var(--yellow); }
  .words { display: grid; grid-template-columns: 1fr 1fr; border-top: 1px solid var(--line); list-style: none; } .words li { display: flex; gap: 12px; padding: 11px 0; border-bottom: 1px solid var(--line); } .words li span { width: 20px; text-align: right; }
  small { display: block; font-size: 13px; } .note { font-size: 13px; padding-bottom: 14px; } .gap { height: 14px; } form { display: flex; flex-direction: column; gap: 14px; }
  .about { display: flex; flex-direction: column; align-items: center; text-align: center; gap: 16px; padding: 12px 12px 30px; } a.row { color: inherit; text-decoration: none; }
</style>
