<!-- The release notes: after an update what is new since the last visit, from the settings all of them. -->
<script lang="ts">
  import { app, t } from '../lib/app.svelte.ts'
  import type { Release } from '../lib/releases.ts'
  import { formatDate } from '../lib/format.ts'
  import Sheet from './Sheet.svelte'
  let { list, onclose }: { list: readonly Release[]; onclose: () => void } = $props()
</script>

<Sheet title={t('whatsNew')} {onclose}>
  {#each list as { version, date, notes } (version)}
    <h3 class="mono"><span>{version}</span>{#if date}<time datetime={date}>{formatDate(date, app.language)}</time>{/if}</h3>
    <ul>{#each notes[app.language] as note}<li>{note}</li>{/each}</ul>
  {/each}
  <button class="btn primary wide" onclick={onclose}>{t('done')}</button>
</Sheet>

<style>
  h3 { display: flex; justify-content: space-between; gap: 12px; font-size: 13px; color: var(--ink-2); margin-bottom: 8px; }
  ul { list-style: none; margin-bottom: 24px; }
  li { padding: 11px 0; border-top: 1px solid var(--line); line-height: 1.45; }
</style>
