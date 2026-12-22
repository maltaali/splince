<!-- Shown instead of an endless splash when the data on this device cannot be opened. -->
<script lang="ts">
  import { app, t } from '../lib/app.svelte.ts'
  import Hold from './Hold.svelte'
  import Mark from './Mark.svelte'
</script>

<div class="broken">
  <div role="alert">
    <Mark size={56} />
    <h1 class="title">{t('brokenTitle')}</h1>
    <p class="muted">{t('brokenNote')}</p>
    <button class="btn primary wide" onclick={() => location.reload()}>{t('retry')}</button>
    <Hold label={t('eraseDevice')} ondone={() => app.attempt(() => app.erase(false))} />
  </div>
</div>

<style>
  .broken { flex: 1; display: grid; place-items: center; padding: 24px; }
  .broken > div { width: min(360px, 100%); display: flex; flex-direction: column; align-items: center; text-align: center; gap: 16px; }
</style>
