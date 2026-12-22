<!-- Splince's mark: the maltasphere stripe, spliced into an S. -->
<script lang="ts">
  let { size = 28, draw = false }: { size?: number; draw?: boolean } = $props()
  const strand = (w: number) =>
    `M${50 + 21 - w} 29 A${21 - w} ${21 - w} 0 1 0 50 ${50 - w} A${21 + w} ${21 + w} 0 1 1 ${29 - w} 71`
</script>

<svg class={{ draw }} width={size} height={size} viewBox="-8 -8 116 116" aria-hidden="true">
  {#each [['var(--red)', 9], ['var(--yellow)', 0], ['var(--sea)', -9]] as [color, w]}
    <path d={strand(w as number)} fill="none" stroke={color as string} stroke-width="9" pathLength="1" />
  {/each}
</svg>

<style>
  .draw path { stroke-dasharray: 1; animation: draw 1.1s cubic-bezier(.7, 0, .2, 1) both; }
  .draw path:nth-child(2) { animation-delay: .1s; }
  .draw path:nth-child(3) { animation-delay: .2s; }
  @keyframes draw { from { stroke-dashoffset: 1; } to { stroke-dashoffset: 0; } }
</style>
