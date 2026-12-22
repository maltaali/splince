<!--
  The three strands: Splince's signature and its status line. Flat when nothing happens; they
  ripple while someone types, speaks, or something is on its way.
-->
<script lang="ts">
  let { level = 0, height = 24, weight = 2, speed = 1 }: {
    level?: number; height?: number; weight?: number; speed?: number
  } = $props()

  const COLORS = ['var(--red)', 'var(--yellow)', 'var(--sea)']
  const STEPS = 96
  let width = $state(300)
  let paths = $state.raw(['', '', ''])
  let current = 0

  function build(time: number, amount: number) {
    const middle = height / 2
    const swing = (middle - weight * 2) * amount
    return COLORS.map((_, strand) => {
      let d = ''
      for (let i = 0; i <= STEPS; i++) {
        const x = i / STEPS
        // Pinned at both ends, like strands held taut.
        const envelope = Math.sin(Math.PI * x) ** 0.7
        const wave =
          Math.sin(x * 9 + time * 2.1 + strand * 0.9) * 0.62 + Math.sin(x * 21 - time * 3.3 + strand * 1.7) * 0.38
        const y = middle + (strand - 1) * weight * (1 + amount * 0.6) + wave * swing * envelope
        d += `${i ? 'L' : 'M'}${(x * width).toFixed(1)} ${y.toFixed(2)}`
      }
      return d
    })
  }

  $effect(() => {
    const target = level
    void width
    let frame = 0
    const calm = matchMedia('(prefers-reduced-motion: reduce)').matches
    const draw = (now: number) => {
      current += (target - current) * 0.12
      if (Math.abs(target - current) < 0.004) current = target
      paths = build(calm ? 0 : (now / 1000) * speed, current)
      if (!calm && (current > 0 || target > 0)) frame = requestAnimationFrame(draw)
    }
    draw(performance.now())
    return () => cancelAnimationFrame(frame)
  })
</script>

<div bind:clientWidth={width} style:height="{height}px" aria-hidden="true">
  <svg {width} {height}>
    {#each paths as d, i}<path {d} fill="none" stroke={COLORS[i]} stroke-width={weight} stroke-linejoin="round" />{/each}
  </svg>
</div>

<style>
  div { width: 100%; overflow: hidden; pointer-events: none; }
</style>
