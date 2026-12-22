<script lang="ts">
  import { app, t } from '../lib/app.svelte.ts'
  import Hold from './Hold.svelte'
  import Mark from './Mark.svelte'
  import Sheet from './Sheet.svelte'
  import Strands from './Strands.svelte'
  let passphrase = $state('')
  let busy = $state(false)
  let wrong = $state(false)
  let forgot = $state(false)
  async function submit(event: SubmitEvent) {
    event.preventDefault()
    busy = true
    await new Promise((resolve) => setTimeout(resolve, 60))
    wrong = !(await app.unlock(passphrase))
    if (wrong) passphrase = ''
    busy = false
  }
</script>

<div class="lock">
  <form class={{ wrong }} onsubmit={submit}>
    <Mark size={56} draw />
    <h1 class="title">{t('locked')}</h1>
    <!-- svelte-ignore a11y_autofocus -->
    <input class="field" type="password" bind:value={passphrase} placeholder={t('passphrase')} autocomplete="current-password" autofocus oninput={() => (wrong = false)} />
    <Strands level={busy ? 1 : 0} height={22} />
    <button class="btn primary wide" disabled={busy || !passphrase}>{t('unlock')}</button>
    <p class="error" role="alert">{wrong ? t('wrongPassphrase') : ''}</p>
    <button type="button" class="label" onclick={() => (forgot = true)}>{t('forgotPassphrase')}</button>
  </form>
</div>
{#if forgot}
  <Sheet title={t('forgotPassphrase')} onclose={() => (forgot = false)}>
    <p class="muted" style="margin-bottom:24px">{t('forgotNote')}</p>
    <Hold label={t('eraseDevice')} ondone={() => app.erase(false)} />
  </Sheet>
{/if}

<style>
  .lock { flex: 1; display: grid; place-items: center; padding: 24px; }
  form { width: min(320px, 100%); display: flex; flex-direction: column; align-items: center; gap: 16px; }
  .field { text-align: center; margin-bottom: -10px; }
  .wrong .field { animation: shake .4s; border-color: var(--red); }
  .error { color: var(--red); min-height: 1.45em; }
  .label { min-height: 44px; }
  @keyframes shake { 20%, 60% { transform: translateX(-7px); } 40%, 80% { transform: translateX(7px); } }
</style>
