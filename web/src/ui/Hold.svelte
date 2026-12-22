<!-- For actions that cannot be undone: the strands fill the button while it is held. -->
<script lang="ts">
  import { t } from '../lib/app.svelte.ts'
  let { label, ondone }: { label: string; ondone: () => void } = $props()
  let holding = $state(false)
  let timer: ReturnType<typeof setTimeout>
  const press = () => {
    if (holding) return
    holding = true
    timer = setTimeout(() => {
      navigator.vibrate?.(60)
      holding = false
      ondone()
    }, 1400)
  }
  const release = () => {
    clearTimeout(timer)
    holding = false
  }
</script>

<button class={['btn wide hold', { holding }]} onpointerdown={press} onpointerup={release} onpointerleave={release}
  onpointercancel={release} oncontextmenu={(event) => event.preventDefault()}
  onkeydown={(event) => (event.key === ' ' || event.key === 'Enter') && !event.repeat && press()} onkeyup={release} onblur={release}>
  <i></i><span>{holding ? t('hold') : label}</span>
</button>

<style>
  .hold { position: relative; overflow: hidden; border-color: var(--red); color: var(--red); touch-action: none; }
  .hold:hover { background: none !important; color: var(--red) !important; }
  i { position: absolute; inset: 0; background: linear-gradient(90deg, var(--red) 0 94%, var(--yellow) 94% 97%, var(--sea) 97%); transform: translateX(-101%); transition: transform 260ms ease-out; }
  .holding i { transform: none; transition: transform 1400ms linear; }
  span { position: relative; transition: color 200ms 300ms; }
  .holding span { color: var(--on-red); }
</style>
