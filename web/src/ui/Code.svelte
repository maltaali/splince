<!-- QR code drawn with the brand's own ink; the finder patterns carry the three colours. -->
<script lang="ts">
  import qrcode from 'qrcode-generator'
  let { text, size = 220 }: { text: string; size?: number } = $props()
  const code = $derived.by(() => {
    const qr = qrcode(0, 'M')
    qr.addData(text)
    qr.make()
    return qr
  })
  const count = $derived(code.getModuleCount())
  const inEye = (r: number, c: number) => (r < 7 && (c < 7 || c >= count - 7)) || (r >= count - 7 && c < 7)
  const dots = $derived.by(() => {
    let d = ''
    for (let r = 0; r < count; r++)
      for (let c = 0; c < count; c++) if (code.isDark(r, c) && !inEye(r, c)) d += `M${c} ${r}h1v1h-1z`
    return d
  })
</script>

<svg viewBox="-3 -3 {count + 6} {count + 6}" width={size} height={size} role="img" aria-label="QR">
  <rect x="-3" y="-3" width={count + 6} height={count + 6} fill="#F6F5F1" />
  <path d={dots} fill="#131412" />
  {#each [[0, 0, '#C4341C'], [count - 7, 0, '#8A6204'], [0, count - 7, '#0E3B43']] as [x, y, color]}
    <rect x={+x + 0.5} y={+y + 0.5} width="6" height="6" fill="none" stroke="#131412" />
    <rect x={+x + 2} y={+y + 2} width="3" height="3" fill={color as string} />
  {/each}
</svg>
