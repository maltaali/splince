<!-- Message state as strands: one when the server has it, two when it arrived, three once read. -->
<script lang="ts">
  import { t } from '../lib/app.svelte.ts'
  let { state, label }: { state: 'pending' | 'failed' | 'sent' | 'delivered' | 'read'; label: boolean } = $props()
  const count = $derived({ pending: 0, failed: 0, sent: 1, delivered: 2, read: 3 }[state])
  const name = $derived(t(state === 'pending' ? 'sending' : state))
</script>

<span class={['status', { read: state === 'read', pending: state === 'pending' }]} title={name}>
  <svg width="16" height="11" viewBox="0 0 16 11" aria-hidden="true">
    {#each [0, 1, 2] as i}<path class={{ on: i < count || (state === 'pending' && i === 0) }} d="M0 {9 - i * 3.5}h16" style:transition-delay="{i * 90}ms" pathLength="1" />{/each}
  </svg>
  <span class={{ sr: !label }}>{name}</span>
</span>

<style>
  .status { display: inline-flex; align-items: center; gap: 6px; }
  path { stroke: var(--ink-2); stroke-width: 2; stroke-dasharray: 1; stroke-dashoffset: 1; transition: stroke-dashoffset 380ms cubic-bezier(.25, 1, .5, 1), stroke 300ms; }
  .on { stroke-dashoffset: 0; }
  .pending path.on { stroke-dasharray: .16 .12; }
  .read path:nth-child(3) { stroke: var(--red); } .read path:nth-child(2) { stroke: var(--yellow); } .read path:nth-child(1) { stroke: var(--sea); }
</style>
