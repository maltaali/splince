<script lang="ts">
  import { cubicOut } from 'svelte/easing'
  import { fly } from 'svelte/transition'
  import { cleanPhrase, createSecrets, formatId, isPhrase, isWord, suggestWords } from '../core/identity.ts'
  import { app, t } from '../lib/app.svelte.ts'
  import type { LinkPackage, LinkRequest } from '../lib/link.ts'
  import { isBundled, serverOrigin, setServerOrigin } from '../lib/session.ts'
  import { Network } from '../core/net.ts'
  import Code from './Code.svelte'
  import Icon from './Icon.svelte'
  import Mark from './Mark.svelte'
  import Strands from './Strands.svelte'

  let step = $state<'hero' | 'server' | 'name' | 'return' | 'confirm' | 'phrase'>('hero')
  let next = $state<'name' | 'return'>('name')
  let name = $state('')
  let invite = $state('')
  let phrase = $state('')
  let origin = $state(serverOrigin())
  let busy = $state(false)
  let error = $state('')
  let transfer = $state<number | null>(null)
  let link = $state.raw<LinkRequest | null>(null)
  let received = $state.raw<LinkPackage | null>(null)
  let waiting: AbortController | null = null

  const words = $derived(cleanPhrase(phrase).split(' ').filter(Boolean))
  const current = $derived(/\s$/.test(phrase) ? '' : (words.at(-1) ?? ''))
  const suggestions = $derived(isWord(current) && words.length === 12 ? [] : suggestWords(current))

  async function go(to: 'name' | 'return') {
    next = to
    error = ''
    if (isBundled && !serverOrigin()) return void (step = 'server')
    await run(async () => {
      await app.loadConfig()
      step = to
      if (to === 'return') await showCode()
    })
  }
  async function saveServer() {
    const address = /^https?:\/\//.test(origin) ? origin : `https://${origin}`
    await run(async () => {
      await app.loadConfig(new URL(address).origin)
      setServerOrigin(new URL(address).origin)
      await go(next)
    })
  }
  async function run(action: () => Promise<void>) {
    busy = true
    error = ''
    try {
      await action()
    } catch (reason) {
      error = app.explain(reason)
    } finally {
      busy = false
    }
  }
  async function showCode() {
    waiting?.abort()
    waiting = new AbortController()
    link = app.requestLink()
    const { signal } = waiting
    link.wait(new Network(serverOrigin()), signal).then((contents) => {
      if (!isPhrase(contents.phrase)) return
      // Anyone who saw the code could have answered it, so the person decides whether this is them.
      received = contents
      step = 'confirm'
    }).catch(() => {})
  }
  async function acceptLink() {
    transfer = 0
    step = 'return'
    await run(() => app.acceptLink(received!, (part) => (transfer = part)))
    transfer = null
  }
  function back() {
    waiting?.abort()
    error = ''
    step = step === 'phrase' || step === 'confirm' ? 'return' : 'hero'
    if (step === 'return') void showCode()
  }
  const rise = (_: Element, { delay = 0 }: { delay?: number } = {}) => ({
    delay, duration: 900, easing: cubicOut, css: (x: number) => `transform: translateY(${(1 - x) * 115}%)`,
  })
  const focus = (element: HTMLElement) => element.focus()
</script>

<div class={['welcome', { hero: step === 'hero' }]}>
  <header>
    {#if step === 'hero'}
      <span class="brand"><Mark size={34} draw /> <b>Splince</b></span>
      <button class="label" lang={app.language === 'tr' ? 'en' : 'tr'} onclick={() => app.saveSettings({ language: app.language === 'tr' ? 'en' : 'tr' })}>{app.language === 'tr' ? 'English' : 'Türkçe'}</button>
    {:else}
      <button class="icon" onclick={back} aria-label={t('back')}><Icon name="back" /></button>
    {/if}
  </header>

  {#if step === 'hero'}
    <div class="sea"><Strands height={Math.min(innerHeight * 0.4, 360)} level={busy ? 1 : 0.6} weight={innerWidth < 700 ? 11 : 16} speed={0.55} /></div>
    <div class="words">
      {#key app.language}
        <h1><span class="mask"><span in:rise={{ delay: 150 }}>{t('heroA')}</span></span><span class="mask"><span in:rise={{ delay: 300 }}>{t('heroB')}</span></span></h1>
      {/key}
      <div class="actions" in:fly={{ y: 20, delay: 700, duration: 600 }}>
        <p class="label">{t('heroNote')}</p>
        <button class="btn primary" onclick={() => go('name')} disabled={busy}>{t('start')}</button>
        <button class="btn" onclick={() => go('return')} disabled={busy}>{t('haveIdentity')}</button>
        {#if error}<p class="error" role="alert">{error}</p>{/if}
      </div>
    </div>
  {:else}
    {#key step}
      <form in:fly={{ y: 24, duration: 500 }} onsubmit={(event) => event.preventDefault()}>
        {#if step === 'server'}
          <h2>{t('server')}</h2>
          <p class="muted">{t('serverHint')}</p>
          <input class="field" bind:value={origin} placeholder="splince.example.com" inputmode="url" autocapitalize="none" spellcheck="false" {@attach focus} />
          <button class="btn primary wide" onclick={saveServer} disabled={busy || !origin}>{t('start')}</button>
        {:else if step === 'name'}
          <h2>{t('yourName')}</h2>
          <input class="big" bind:value={name} maxlength="40" autocomplete="nickname" aria-label={t('yourName')} {@attach focus} />
          <Strands level={busy ? 1 : name ? 0.35 : 0} height={26} />
          <p class="muted">{t('nameHint')}</p>
          {#if app.config?.registration === 'invite'}<input class="field" bind:value={invite} placeholder={t('inviteCode')} autocapitalize="none" />{/if}
          <button class="btn primary wide" type="submit" disabled={busy || !name.trim()} onclick={() => run(() => app.createIdentity(name, invite))}>{t('start')}</button>
        {:else if step === 'return'}
          <h2>{transfer === null ? t('welcomeBack') : t('transferring')}</h2>
          {#if transfer !== null}
            <Strands level={1} height={60} weight={4} />
            <progress value={transfer}></progress>
          {:else}
            <p class="muted">{t('linkThisNote')}</p>
            {#if link}
              <div class="code"><Code text={link.code} size={232} /></div>
              <div class="waiting"><Strands level={0.6} height={16} weight={1.5} /><span class="label">{t('waitingDevice')}</span></div>
              <button class="btn wide" type="button" onclick={() => { navigator.clipboard.writeText(link!.code); app.say(t('copied')) }}><Icon name="copy" size={18} />{t('copyCode')}</button>
            {/if}
            <button class="btn wide" type="button" onclick={() => { waiting?.abort(); step = 'phrase' }}><Icon name="key" size={18} />{t('usePhrase')}</button>
          {/if}
        {:else if step === 'confirm'}
          <h2>{t('isThisYou')}</h2>
          <p class="mono id">{formatId(createSecrets(received!.phrase).account)}</p>
          <p class="muted">{t('isThisYouNote')}</p>
          <button class="btn primary wide" type="button" onclick={acceptLink}>{t('thisIsMe')}</button>
          <button class="btn wide" type="button" onclick={back}>{t('cancel')}</button>
        {:else}
          <h2>{t('phraseField')}</h2>
          <textarea class="field mono" rows="4" bind:value={phrase} autocapitalize="none" autocomplete="off" spellcheck="false" {@attach focus} aria-label={t('phrase')}></textarea>
          <div class="chips">
            {#each suggestions as word (word)}<button type="button" class="btn small mono" onclick={() => (phrase = [...words.slice(0, -1), word].join(' ') + ' ')}>{word}</button>{/each}
            <span class="label count">{words.length}/12</span>
          </div>
          {#if words.length >= 12 && !isPhrase(phrase)}<p class="error">{t('phraseWrong')}</p>{/if}
          <p class="muted">{t('recoverNote')}</p>
          <button class="btn primary wide" type="submit" disabled={busy || !isPhrase(phrase)} onclick={() => run(() => app.recover(phrase))}>{t('recover')}</button>
        {/if}
        {#if error}<p class="error" role="alert">{error}</p>{/if}
      </form>
    {/key}
  {/if}
  <div class="stripe"></div>
</div>

<style>
  .welcome { flex: 1; min-height: 0; display: flex; flex-direction: column; position: relative; overflow: hidden auto; }
  header { display: flex; justify-content: space-between; align-items: center; padding: 14px clamp(20px, 4vw, 64px); min-height: 72px; flex: none; z-index: 1; }
  .brand { display: flex; align-items: center; gap: 10px; font-size: 18px; }
  header button.label { min-height: 44px; }
  .sea { position: absolute; left: 0; right: 0; top: 16%; }
  .words { margin-top: auto; padding: 0 clamp(20px, 4vw, 64px) clamp(24px, 5vh, 56px); display: flex; justify-content: space-between; align-items: flex-end; gap: 32px; z-index: 1; }
  h1 { font-size: clamp(3.2rem, min(10vw, 17vh), 9.5rem); line-height: .92; letter-spacing: -.04em; }
  .mask { display: block; overflow: hidden; padding: .06em 0 .16em; margin-bottom: -.16em; }
  .mask span { display: block; }
  .actions { display: flex; flex-direction: column; gap: 12px; width: 300px; flex: none; }
  .actions .label { margin-bottom: 8px; }
  form { width: min(440px, 100%); margin: auto; padding: 0 24px 48px; display: flex; flex-direction: column; gap: 18px; }
  h2 { font-size: clamp(2rem, 6vw, 2.75rem); line-height: 1; letter-spacing: -.035em; }
  .big { font: 500 clamp(1.8rem, 7vw, 2.5rem)/1.2 var(--font); letter-spacing: -.02em; width: 100%; margin-bottom: -18px; }
  .big:focus-visible { outline: none; }
  .code { width: max-content; margin: auto; border: 1px solid var(--line); }
  .id { font-size: 18px; line-height: 1.6; user-select: all; }
  .waiting { display: grid; grid-template-columns: 1fr auto; gap: 14px; align-items: center; }
  .chips { display: flex; gap: 8px; min-height: 34px; align-items: center; }
  .count { margin-left: auto; }
  .error { color: var(--red); font-weight: 500; }
  progress { appearance: none; width: 100%; height: 3px; border: 0; background: var(--line); }
  progress::-webkit-progress-bar { background: var(--line); } progress::-webkit-progress-value { background: var(--ink); } progress::-moz-progress-bar { background: var(--ink); }
  @media (max-width: 760px) { .words { flex-direction: column; align-items: stretch; } .actions { width: 100%; } .sea { top: 14%; } }
</style>
