/**
 * The maltasphere wave as a scene change: the new picture rises behind three rippling strands.
 * Falls back to an instant change where view transitions are missing or motion is unwanted.
 */
const STRANDS = ['#C4341C', '#E5A815', '#0E3B43']
const DURATION = 850
const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches

/** Height of the water line at `x` (0–1) when the sweep is `progress` (0–1) done, in percent. */
function line(x: number, progress: number): number {
  const swell = Math.sin(Math.PI * progress) * 9
  return 112 - progress * 126 + Math.sin(x * 9 + progress * 9) * swell + Math.sin(x * 23 - progress * 14) * swell * 0.35
}

const ease = (x: number) => (x < 0.5 ? 4 * x ** 3 : 1 - (-2 * x + 2) ** 3 / 2)

export async function sweep(change: () => void): Promise<void> {
  if (!document.startViewTransition || calm()) return change()
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  svg.setAttribute('viewBox', '0 0 100 100')
  svg.setAttribute('preserveAspectRatio', 'none')
  svg.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;z-index:99;pointer-events:none;view-transition-name:wave'
  const paths = STRANDS.map((color) => {
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path')
    path.setAttribute('fill', 'none')
    path.setAttribute('stroke', color)
    path.setAttribute('stroke-width', '10')
    path.setAttribute('vector-effect', 'non-scaling-stroke')
    svg.append(path)
    return path
  })
  document.body.append(svg)
  const transition = document.startViewTransition(change)
  try {
    await transition.ready
    const steps = Array.from({ length: 49 }, (_, i) => i / 48)
    const frames = Array.from({ length: 31 }, (_, i) => {
      const progress = i / 30
      const edge = steps.map((x) => `${x * 100}% ${line(x, progress)}%`).join()
      return `polygon(${edge},100% 130%,0% 130%)`
    })
    const reveal = document.documentElement.animate(
      { clipPath: frames },
      { duration: DURATION, pseudoElement: '::view-transition-new(root)', fill: 'both' },
    )
    // Both follow the same clock, so the strands always ride on the edge.
    reveal.pause()
    const start = performance.now()
    const draw = (now: number) => {
      const progress = ease(Math.min(1, (now - start) / DURATION))
      const thickness = 1000 / innerHeight
      paths.forEach((path, index) =>
        path.setAttribute('d', 'M' + steps.map((x) => `${x * 100} ${line(x, progress) + (index - 1) * thickness}`).join('L')),
      )
      if (progress < 1) {
        reveal.currentTime = progress * DURATION
        requestAnimationFrame(draw)
      } else reveal.finish()
    }
    requestAnimationFrame(draw)
    await transition.finished
  } finally {
    svg.remove()
  }
}
