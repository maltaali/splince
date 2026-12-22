<!-- A photo, or the initial over strands whose shape is derived from the id and thus always the same. -->
<script lang="ts">
  let { id, name, image = '', size = 44, ring = 0 }: {
    id: string; name: string; image?: string; size?: number; ring?: number
  } = $props()

  const seed = $derived([...id].reduce((hash, char) => (hash * 31 + char.charCodeAt(0)) >>> 0, 7))
  const strands = $derived.by(() => {
    const phase = (seed % 628) / 100
    const tilt = ((seed >> 9) % 40) - 20
    const swing = 6 + ((seed >> 5) % 9)
    return [0, 1, 2].map((strand) => {
      let d = ''
      for (let x = -5; x <= 105; x += 10)
        d += `${x < 0 ? 'M' : 'L'}${x} ${(74 + (strand - 1) * 8 + (tilt * (x - 50)) / 100 + Math.sin(x / 17 + phase) * swing).toFixed(1)}`
      return d
    })
  })
  const letter = $derived([...(name || '?')][0].toLocaleUpperCase())
</script>

<span class="avatar" style:--size="{size}px" style:--ring={ring}>
  {#if image}
    <img src="data:image/webp;base64,{image.replaceAll('-', '+').replaceAll('_', '/')}" alt="" draggable="false" />
  {:else}
    <svg viewBox="0 0 100 100" aria-hidden="true">
      {#each strands as d, i}<path {d} stroke={['var(--red)', 'var(--yellow)', 'var(--sea)'][i]} />{/each}
      <text x="50" y="50">{letter}</text>
    </svg>
  {/if}
</span>

<style>
  .avatar {
    width: var(--size); height: var(--size); flex: none; border-radius: 50%; background: var(--paper-2);
    display: block; position: relative;
  }
  /* The brand's speaking ring, growing with the voice. */
  .avatar::after {
    content: ''; position: absolute; inset: 0; border-radius: 50%; pointer-events: none;
    box-shadow: 0 0 0 calc(var(--ring) * 2px + min(var(--ring) * 20, 1) * 2px) var(--paper), 0 0 0 calc(var(--ring) * 5px + min(var(--ring) * 20, 1) * 4px) var(--yellow);
    opacity: min(calc(var(--ring) * 20), 1); transition: box-shadow 90ms linear, opacity 200ms;
  }
  img, svg { width: 100%; height: 100%; border-radius: 50%; object-fit: cover; }
  path { fill: none; stroke-width: 7; }
  text {
    font: 700 46px var(--font); fill: var(--ink); text-anchor: middle; dominant-baseline: central;
    paint-order: stroke; stroke: var(--paper-2); stroke-width: 9px;
  }
</style>
