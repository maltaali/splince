<!-- A dialog: slides up from the bottom on phones, centred on larger screens. -->
<script lang="ts">
  import type { Snippet } from 'svelte'
  import { fade } from 'svelte/transition'
  import { quintOut } from 'svelte/easing'
  let { onclose, title = '', children }: { onclose: () => void; title?: string; children: Snippet } = $props()

  let drag = $state(0)
  let from: number | null = null
  const rise = (_: Element) => ({
    duration: 420, easing: quintOut,
    css: (x: number) => (innerWidth < 700 ? `transform: translateY(${(1 - x) * 100}%)` : `transform: translateY(${(1 - x) * 28}px); opacity: ${x}`),
  })
  const modal = (dialog: HTMLDialogElement) => {
    dialog.showModal()
    return () => dialog.close()
  }
</script>

<dialog {@attach modal} oncancel={(event) => { event.preventDefault(); onclose() }} aria-label={title}>
  <div class="shade" transition:fade={{ duration: 200 }} onclick={onclose} role="presentation"></div>
  <div class="sheet" transition:rise style:translate="0 {drag}px">
    <div class="grip" role="presentation"
      onpointerdown={(event) => { from = event.clientY; event.currentTarget.setPointerCapture(event.pointerId) }}
      onpointermove={(event) => { if (from !== null) drag = Math.max(0, event.clientY - from) }}
      onpointerup={() => { if (drag > 90) onclose(); from = null; drag = 0 }}><i></i></div>
    {#if title}<h2 class="title">{title}</h2>{/if}
    <div class="body scroll">{@render children()}</div>
    <div class="stripe"></div>
  </div>
</dialog>

<style>
  dialog { position: fixed; inset: 0; width: 100%; height: 100%; max-width: none; max-height: none; border: 0; background: none; color: inherit; display: grid; place-items: end center; overflow: hidden; }
  dialog::backdrop { background: none; }
  .shade { position: absolute; inset: 0; background: rgb(19 20 18 / .5); }
  .sheet { position: relative; width: 100%; max-height: calc(100% - 40px); background: var(--paper); display: flex; flex-direction: column; border-radius: var(--r-sheet) var(--r-sheet) 0 0; overflow: hidden; box-shadow: 0 40px 80px -30px rgb(0 0 0 / .55); }
  .grip { padding: 10px; touch-action: none; }
  .grip i { display: block; width: 36px; height: 4px; margin: auto; border-radius: var(--pill); background: var(--line); }
  h2 { padding: 6px var(--s5) var(--s3); }
  .body { padding: 0 var(--s5) max(var(--s5), env(safe-area-inset-bottom)); }
  @media (min-width: 700px) {
    dialog { place-items: center; }
    .sheet { width: 420px; border-radius: var(--r-sheet); }
    .grip { display: none; }
    h2 { padding-top: var(--s5); }
    .body { padding-top: 4px; }
  }
</style>
