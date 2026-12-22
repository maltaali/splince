<!-- Context menu near the pointer. -->
<script lang="ts" module>
  import type { IconName } from './Icon.svelte'
  export interface MenuItem { label: string; icon: IconName; danger?: boolean; run: () => unknown }
</script>

<script lang="ts">
  import type { Snippet } from 'svelte'
  import Icon from './Icon.svelte'
  let { x, y, items, onclose, top }: { x: number; y: number; items: MenuItem[]; onclose: () => void; top?: Snippet } = $props()
  const place = (dialog: HTMLDialogElement) => {
    dialog.showModal()
    const { width, height } = dialog.getBoundingClientRect()
    dialog.style.left = `${Math.max(12, Math.min(x, innerWidth - width - 12))}px`
    dialog.style.top = `${Math.max(12, Math.min(y, innerHeight - height - 12))}px`
    dialog.style.transformOrigin = `${x > innerWidth - width - 12 ? 'right' : 'left'} ${y > innerHeight - height - 12 ? 'bottom' : 'top'}`
  }
</script>

<dialog {@attach place} onclick={(event) => event.target === event.currentTarget && onclose()} oncancel={onclose} oncontextmenu={(event) => event.preventDefault()}>
  <div class="menu">
    {@render top?.()}
    {#each items as item (item.label)}
      <button class={{ danger: item.danger }} onclick={() => { onclose(); void item.run() }}><Icon name={item.icon} size={18} />{item.label}</button>
    {/each}
  </div>
</dialog>

<style>
  dialog { position: fixed; margin: 0; border: 1px solid var(--ink); border-radius: calc(var(--r) + 4px); overflow: hidden; background: var(--paper); color: var(--ink); box-shadow: 0 24px 50px -20px rgb(0 0 0 / .5); animation: open .22s cubic-bezier(.25, 1, .5, 1); }
  dialog::backdrop { background: rgb(19 20 18 / .18); }
  .menu { min-width: 220px; padding: 5px; }
  button { display: flex; align-items: center; gap: 12px; width: 100%; min-height: 44px; padding: 0 12px; border-radius: calc(var(--r) - 1px); font-weight: 500; }
  button:hover, button:focus-visible { background: var(--ink); color: var(--paper); outline: none; }
  .danger { color: var(--red); }
  @keyframes open { from { opacity: 0; transform: scale(.92); } }
</style>
